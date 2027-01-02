const fs = require("fs");
const { collectNotionItems, fetchNotionPage } = require("./collect-notion-api");
const { collectPageUpdates } = require("./notion-page-changes");
const { resolveReportReferences } = require("./report-references");
const { collectSessionItems } = require("./collect-session");
const { assertSafeCommitEvidence, collectAll } = require("./collector");
const { mergeItemsIntoAutoContent } = require("./merger");
const { bindSummaryProvenance } = require("./summary-provenance");
const { classifyPresentationNotes } = require("./presentation-note-classifier");
const { buildNotionBriefing, buildPimCpuComparison, pimCpuComparisonKind } = require("./notion-briefing");
const { fetchPageMarkdown } = require("./notion-issue-publisher");
const {
  archiveSnapshot,
  buildSnapshotPath,
  readSnapshot,
  sealSnapshot,
  writeJsonAtomic,
} = require("./report-artifact");
const { dateRange } = require("./report-range");
const { buildContent, formatDate } = require("./publisher");

const COMMIT_BODY_CREDENTIAL_SCAN_VERSION = 32;

const DROPPED_SOURCES = new Set(["git_commit", "pull_request", "issue"]);
const DROPPED_KINDS = new Set([
  "credential", "credential_assignment", "credential_html_entity", "credential_incomplete_markup",
  "redmine_api_key", "authorization", "github_token", "provider_api_key", "slack_token",
  "slack_webhook", "credential_url", "normalization_limit",
]);

function safeWarningField(value, pattern, maxLength) {
  if (typeof value !== "string" || value.length > maxLength || !pattern.test(value)) return "[invalid]";
  try {
    assertSafeCommitEvidence(value);
    return value;
  } catch (error) {
    if (error.code === "COMMIT_BODY_CREDENTIAL_DETECTED") return "[REDACTED]";
    throw error;
  }
}

function warnDroppedEvidence(snapshot) {
  const dropped = Array.isArray(snapshot.droppedEvidence) ? snapshot.droppedEvidence : [];
  for (const entry of dropped) {
    const source = DROPPED_SOURCES.has(entry?.source) ? entry.source : "unknown";
    const repo = safeWarningField(entry?.repo, /^[\p{L}\p{N}_.-]+$/u, 100);
    const refPattern = source === "git_commit" ? /^[a-f0-9]{12}$/i
      : /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}#[1-9][0-9]{0,14}$/;
    const ref = source === "unknown" ? "[invalid]" : safeWarningField(entry?.ref, refPattern, 156);
    const kind = DROPPED_KINDS.has(entry?.kind) ? entry.kind : "unknown";
    // Project the four diagnostic fields; never serialize the source record itself.
    console.warn(`[collect][WARN] dropped credential-suspect evidence ${JSON.stringify({ source, repo, ref, kind })}`);
  }
}

function commitBodyEvidenceRepos(config) {
  const configuredRepos = {
    ...(config.unavailableRepos || {}),
    ...(config.repos || {}),
  };
  return Object.entries(configuredRepos)
    .filter(([, repo]) => repo && repo.includeCommitBody === true)
    .map(([name]) => name)
    .sort();
}

function commitBodyEvidenceEnabled(config) {
  return commitBodyEvidenceRepos(config).length > 0;
}

function commitBodyAvailableRepos(config) {
  if (!sourceEnabled(config, "git", true)) return [];
  return Object.entries(config.repos || {})
    .filter(([, repo]) => repo && repo.includeCommitBody === true)
    .map(([name]) => name)
    .sort();
}

function githubChangeEvidenceTargets(config) {
  if (!sourceEnabled(config, "git", true)) return [];
  const defaultOwner = String(config.env?.githubOwner || "").trim() || null;
  return Object.entries(config.repos || {})
    .map(([name, repo]) => ({
      sourceRepository: name,
      owner: String(repo?.githubOwner || defaultOwner || "").trim() || null,
      repository: String(repo?.githubRepo || name).trim(),
    }))
    .sort((left, right) => left.sourceRepository.localeCompare(right.sourceRepository));
}

function githubChangeEvidenceEnabled(config) {
  return Boolean(config.env?.githubToken)
    && githubChangeEvidenceTargets(config).some(target => target.owner && target.repository);
}

function sameGithubTargets(boundTargets, configuredTargets) {
  return Array.isArray(boundTargets)
    && boundTargets.length === configuredTargets.length
    && boundTargets.every((target, index) => {
      const configured = configuredTargets[index];
      return target && configured
        && target.sourceRepository === configured.sourceRepository
        && target.owner === configured.owner
        && target.repository === configured.repository;
    });
}

function commitBodyContractRelevant(snapshot, config) {
  const securityContracts = snapshot && snapshot.securityContracts;
  const boundRepos = securityContracts && securityContracts.commitBodyRepositories;
  const boundGithubTargets = securityContracts && securityContracts.githubChangeEvidenceTargets;
  return (Boolean(config.sources) && sourceEnabled(config, "git", true))
    || commitBodyEvidenceEnabled(config)
    || githubChangeEvidenceTargets(config).length > 0
    || (Array.isArray(boundRepos) && boundRepos.length > 0)
    || Array.isArray(boundGithubTargets)
    || typeof securityContracts?.githubChangeEvidenceEnabled === "boolean";
}

function hasCurrentCommitBodyCredentialContract(snapshot, config) {
  const boundRepos = snapshot && snapshot.securityContracts
    && snapshot.securityContracts.commitBodyRepositories;
  const boundAvailableRepos = snapshot && snapshot.securityContracts
    && snapshot.securityContracts.commitBodyAvailableRepositories;
  const boundGithubEnabled = snapshot && snapshot.securityContracts
    && snapshot.securityContracts.githubChangeEvidenceEnabled;
  const boundGithubTargets = snapshot && snapshot.securityContracts
    && snapshot.securityContracts.githubChangeEvidenceTargets;
  const configuredRepos = commitBodyEvidenceRepos(config);
  const availableRepos = commitBodyAvailableRepos(config);
  const githubEnabled = githubChangeEvidenceEnabled(config);
  const githubTargets = githubChangeEvidenceTargets(config);
  return snapshot
    && snapshot.securityContracts
    && snapshot.securityContracts.commitBodyCredentialScan
      === COMMIT_BODY_CREDENTIAL_SCAN_VERSION
    && Array.isArray(boundRepos)
    && boundRepos.length === configuredRepos.length
    && boundRepos.every((name, index) => name === configuredRepos[index])
    && Array.isArray(boundAvailableRepos)
    && boundAvailableRepos.length === availableRepos.length
    && boundAvailableRepos.every((name, index) => name === availableRepos[index])
    && boundGithubEnabled === githubEnabled
    && sameGithubTargets(boundGithubTargets, githubTargets);
}

function assertSnapshotSecurityContract(snapshot, config) {
  if (!commitBodyContractRelevant(snapshot, config)
    || hasCurrentCommitBodyCredentialContract(snapshot, config)) return;
  const error = new Error(
    "Snapshot does not match the current commit-body credential scan contract; recollect before generation or publication"
  );
  error.code = "SNAPSHOT_SECURITY_CONTRACT_MISSING";
  throw error;
}

function countGitLines(gitResult) {
  return Object.values(gitResult || {}).reduce((total, value) => {
    return total + String(value || "").split("\n").filter((line) => line.trim()).length;
  }, 0);
}

function sourceEnabled(config, source, defaultValue = true) {
  const setting = config.sources && config.sources[source];
  return setting && typeof setting.enabled === "boolean" ? setting.enabled : defaultValue;
}

function sourceResult(status, count, data, error) {
  return {
    status,
    count,
    ...(error ? { error } : {}),
    data,
  };
}

function loadExistingSnapshot(snapshotPath, forceCollect, config) {
  if (!fs.existsSync(snapshotPath) || forceCollect) return null;
  const snapshot = readSnapshot(snapshotPath, { allowPartial: true });
  // sealed 결과만 멱등 재사용한다. partial 결과는 다음 collect에서 자동 재시도한다.
  if (snapshot.status !== "sealed") return null;
  return commitBodyContractRelevant(snapshot, config)
    && !hasCurrentCommitBodyCredentialContract(snapshot, config)
    ? null
    : snapshot;
}

async function hydrateNotionBriefings(items, candidates, config, apiKey, deps, warnings) {
  if (!apiKey) return items;
  const candidateIds = new Set((candidates || []).map(candidate => candidate.pageId).filter(Boolean));
  const cpuPageIds = new Set(items.filter(item => item.pageId && pimCpuComparisonKind(item))
    .slice(-4).map(item => item.pageId));
  const hydrated = [];
  for (const item of items) {
    const presentation = Number(config.env.reportDepth) >= 3
      && item.sourceDb === "knowledgeBase" && candidateIds.has(item.pageId);
    const cpuKind = cpuPageIds.has(item.pageId) ? pimCpuComparisonKind(item) : null;
    if (!item.pageId || (!presentation && !cpuKind)) {
      hydrated.push(item);
      continue;
    }
    try {
      const markdown = await deps.fetchPageMarkdown({ notionKey: apiKey }, item.pageId);
      const briefing = presentation ? deps.buildNotionBriefing(markdown, { summary: item.summary }) : {};
      const comparison = cpuKind ? buildPimCpuComparison(markdown, cpuKind) : [];
      hydrated.push({
        ...item,
        ...(Object.keys(briefing).length && { briefing }),
        ...(comparison.length && { summary: [item.summary, ...comparison].filter(Boolean).join("\n") }),
      });
    } catch (error) {
      const source = presentation ? "발표 상세" : "CPU 계측";
      warnings.push(`Notion ${source} 수집 실패: ${item.pageId} (${error.message})`);
      hydrated.push(item);
    }
  }
  return hydrated;
}

async function collectSnapshot(config, meetingDate, options = {}) {
  const snapshotPath = options.snapshotPath || buildSnapshotPath(meetingDate, config);
  const forceCollect = options.forceCollect ?? config.env.forceCollect;
  const existing = loadExistingSnapshot(snapshotPath, forceCollect, config);
  if (existing) {
    warnDroppedEvidence(existing);
    console.log(`[collect] sealed snapshot 재사용: ${snapshotPath}`);
    return { snapshot: existing, snapshotPath, reused: true };
  }

  const deps = {
    buildNotionBriefing,
    buildContent,
    classifyPresentationNotes,
    collectAll,
    collectNotionItems,
    collectPageUpdates,
    collectSessionItems,
    dateRange,
    fetchPageMarkdown,
    fetchNotionPage,
    mergeItemsIntoAutoContent,
    ...(options.deps || {}),
  };
  const range = deps.dateRange(meetingDate);
  const failures = [];
  const warnings = [];

  let notionItems = [];
  let notionStatus = "skipped";
  if (sourceEnabled(config, "notion", false)) {
    if (!process.env.NOTION_API_KEY && !options.notionApiKey) {
      notionStatus = "failed";
      failures.push("notion: NOTION_API_KEY not set");
    } else {
      try {
        notionItems = await deps.collectNotionItems(
          config,
          range.startInclusive,
          range.end.toISOString(),
          options.notionApiKey,
          { onWarning: (warning) => warnings.push(warning) }
        );
        notionStatus = "success";
        if (notionItems.some((item) => item.timePrecision === "day")) {
          warnings.push("Notion date 속성 항목은 날짜 정밀도라 마지막 KST 날짜 전체를 포함함");
        }
      } catch (error) {
        notionStatus = "failed";
        failures.push(`notion: ${error.message}`);
      }
    }
  } else {
    console.log("[collect] notion: disabled");
  }

  let sessionItems = [];
  let sessionStatus = "skipped";
  if (sourceEnabled(config, "session", false)) {
    try {
      sessionItems = deps.collectSessionItems(config, range.startDate, range.endDate);
      sessionStatus = "success";
      if (sessionItems.some((item) => item.timePrecision === "day")) {
        warnings.push("session 항목은 날짜 정밀도라 06:00 경계를 시각 단위로 판별할 수 없음");
      }
    } catch (error) {
      sessionStatus = "failed";
      failures.push(`session: ${error.message}`);
    }
  } else {
    console.log("[collect] session: disabled");
  }

  let gitResult = {};
  let gitStatus = "skipped";
  let gitError;
  const gitCollectionContext = {};
  if (sourceEnabled(config, "git", true)) {
    try {
      gitResult = await deps.collectAll(config, range.startInclusive, range.end.toISOString(), {
        collectionContext: gitCollectionContext,
        ...(options.githubFetch ? { fetch: options.githubFetch } : {}),
      });
      gitStatus = "success";
    } catch (error) {
      // Credential evidence must abort before any partial snapshot or candidate artifact is written.
      // ALLOW_PARTIAL_SNAPSHOT is for unavailable sources, not for publishing sensitive input.
      if (error && error.code === "COMMIT_BODY_CREDENTIAL_DETECTED") throw error;
      gitStatus = "failed";
      gitError = error.message;
      failures.push(`git: ${gitError}`);
    }
  }
  const changeEvidence = gitCollectionContext.changeEvidence || {
    contractVersion: "v1",
    status: gitStatus === "failed" ? "failed" : "skipped",
    records: [],
    errors: [],
  };
  if (changeEvidence.status === "degraded") {
    warnings.push(
      `GitHub 변경 증거 수집이 degraded mode로 완료됨: commit fallback 사용 (${changeEvidence.errors.length}건)`
    );
  }

  const presentationCandidates = deps.classifyPresentationNotes(notionItems, {
    threshold: config.env.presentationNoteThreshold,
  });
  notionItems = await hydrateNotionBriefings(
    notionItems,
    presentationCandidates,
    config,
    options.notionApiKey || process.env.NOTION_API_KEY,
    deps,
    warnings
  );
  // Explicit historical references are metadata, not new weekly activities.
  // A configured reference failure must not silently become a publishable partial run.
  notionItems = await resolveReportReferences(notionItems, config, pageId =>
    deps.fetchNotionPage(options.notionApiKey || process.env.NOTION_API_KEY, pageId));
  // 기존 페이지는 맨 뒤에 더한다. 위의 발표노트 후보, 본문 보충, 자료 링크는 페이지 전체를 이번 주 것으로 본다.
  let skippedPageUpdates = [];
  if (notionStatus === "success") {
    const updates = await deps.collectPageUpdates(config, range.startInclusive, range.end.toISOString(),
      options.notionApiKey || process.env.NOTION_API_KEY, { knownIds: new Set(notionItems.map((item) => item.pageId)) });
    notionItems = [...notionItems, ...updates.items];
    skippedPageUpdates = updates.skipped;
  }

  const summarySpans = [];
  const autoContent = deps.mergeItemsIntoAutoContent(
    gitResult,
    notionItems,
    sessionItems,
    config,
    {
      start: range.startInclusive,
      end: range.end.toISOString(),
      dayStart: range.startDate.slice(0, 10),
      dayEnd: range.endDate.slice(0, 10),
    },
    summarySpans
  );
  const emittedBlocks = {};
  const rawContent = deps.buildContent(meetingDate, autoContent, config, emittedBlocks);
  const sourceDetails = bindSummaryProvenance(
    autoContent, rawContent, summarySpans, config.repos, emittedBlocks
  );

  const snapshot = sealSnapshot({
    securityContracts: {
      commitBodyCredentialScan: COMMIT_BODY_CREDENTIAL_SCAN_VERSION,
      commitBodyRepositories: commitBodyEvidenceRepos(config),
      commitBodyAvailableRepositories: commitBodyAvailableRepos(config),
      githubChangeEvidenceEnabled: githubChangeEvidenceEnabled(config),
      githubChangeEvidenceTargets: githubChangeEvidenceTargets(config),
    },
    collectedAt: new Date().toISOString(),
    meetingDate: formatDate(meetingDate),
    range: {
      startInclusive: range.startInclusive,
      endExclusive: range.endExclusive,
      displayStart: range.startDate,
      displayEnd: range.endDate,
      timeZone: "Asia/Seoul",
    },
    status: failures.length ? "partial" : "sealed",
    failures,
    warnings,
    // Dropped credential-suspect evidence: source/repo/ref/kind only, never in failures.
    droppedEvidence: gitCollectionContext.droppedEvidence || [],
    // 이어 쓴 내용을 모으지 못한 기존 Notion 페이지. 지금 수집에는 영향이 없어 failures에 넣지 않는다.
    skippedPageUpdates,
    sources: {
      git: {
        ...sourceResult(gitStatus, countGitLines(gitResult), gitResult, gitError),
        changeEvidence,
      },
      notion: sourceResult(notionStatus, notionItems.length, notionItems),
      session: sourceResult(sessionStatus, sessionItems.length, sessionItems),
    },
    autoContent,
    rawContent,
    ...(sourceDetails ? { sourceDetails } : {}),
    presentationCandidates,
  });

  warnDroppedEvidence(snapshot);

  if (fs.existsSync(snapshotPath)) {
    const previous = readSnapshot(snapshotPath, { allowPartial: true });
    if (previous.contentHash === snapshot.contentHash) {
      console.log(`[collect] 원본 변경 없음; 기존 snapshot 유지: ${snapshotPath}`);
      return { snapshot: previous, snapshotPath, reused: true };
    }
    if (commitBodyContractRelevant(previous, config)
      && !hasCurrentCommitBodyCredentialContract(previous, config)) {
      console.log(`[collect] 현재 보안 계약과 다른 이전 snapshot을 재수집 결과로 교체: ${snapshotPath}`);
    } else {
      const archived = archiveSnapshot(snapshotPath, previous);
      console.log(`[collect] 이전 snapshot 보존: ${archived}`);
    }
  }

  writeJsonAtomic(snapshotPath, snapshot);
  console.log(`[collect] snapshot 저장: ${snapshotPath} (${snapshot.status})`);
  return { snapshot, snapshotPath, reused: false };
}

function loadSnapshot(config, meetingDate, options = {}) {
  const snapshotPath = options.snapshotPath || buildSnapshotPath(meetingDate, config);
  const snapshot = readSnapshot(snapshotPath, {
    allowPartial: options.allowPartial ?? config.env.allowPartialSnapshot,
  });
  const expectedDate = formatDate(meetingDate);
  if (snapshot.meetingDate !== expectedDate) {
    throw new Error(
      `Snapshot meetingDate mismatch: expected ${expectedDate}, got ${snapshot.meetingDate}`
    );
  }
  assertSnapshotSecurityContract(snapshot, config);
  warnDroppedEvidence(snapshot);
  return { snapshot, snapshotPath };
}

module.exports = {
  COMMIT_BODY_CREDENTIAL_SCAN_VERSION,
  assertSnapshotSecurityContract,
  collectSnapshot,
  countGitLines,
  loadSnapshot,
  sourceEnabled,
};
