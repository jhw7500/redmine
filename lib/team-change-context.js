const { translateLine, stripTypePrefix } = require("./collector");

const { buildFactCatalog } = require("./fact-catalog");
const { hashObject } = require("./report-artifact");
const { validateV2ReportContract } = require("./report-contract");
const { validateSourceCoverage } = require("./source-coverage");
const { parseAnnotatedDraft } = require("./annotated-draft");
const { stripAstralChars } = require("./text-normalization");

// Keep original IDs and spans for verdict reconstruction. Bind output permissions
// to the immutable catalog so revalidation never depends on current repo settings.
function buildReportCatalog(source, systemFacts, options) {
  const catalog = buildFactCatalog(source, systemFacts, options);
  if (!options?.omittedLines?.size) return catalog;
  const facts = catalog.facts.map(fact =>
    fact.sourceLocation && options.omittedLines.has(fact.sourceLocation.line - 1)
      ? { ...fact, outputAllowed: false } : fact
  );
  const payload = { schemaVersion: catalog.schemaVersion, facts };
  return { ...payload, catalogHash: hashObject(payload) };
}

function validateReportWithTeamContext(source, annotated, catalog, coverage, options) {
  const result = validateV2ReportContract(source, annotated, catalog, coverage, options);
  const excluded = new Set(catalog.facts.filter(f => f.outputAllowed === false).map(f => f.id));
  if (!excluded.size) return result;
  // Parse exactly the same text as the fact validator, after coverage markers are removed.
  const content = coverage ? validateSourceCoverage(annotated, coverage).cleanContent : annotated;
  for (const { factId } of parseAnnotatedDraft(stripAstralChars(String(content))).claims) {
    if (!excluded.has(factId)) continue;
    result.validation.status = "FAIL";
    result.validation.issues.push({
      severity: "error", code: "fact_evidence_mismatch", factId,
      message: "팀 요약에서 제외한 원문 근거를 사용할 수 없습니다.",
    });
  }
  return result;
}

function reviewLabel(record) {
  const notes = [];
  if (record.mergedAt) {
    const time = Date.parse(record.mergedAt);
    if (!Number.isFinite(time)) return "";
    notes.push("병합 시각 " + new Date(time).toISOString());
  } else if (record.commit) {
    notes.push("개별 커밋");
  }
  if (record.usedEvidence?.includes("linked_issue")) notes.push("이슈 목표 제외, 병합 제목과 변경란만 사용");
  let fields;
  if (record.usedEvidence?.includes("pull_request")) {
    fields = record.pullRequest?.contract?.fields;
  } else if (record.usedEvidence?.includes("structured_commit")) {
    // Mirror pullRequestItem: only the first valid covered commit supplies the details.
    const selected = record.commit || record.coveredCommits?.find(
      commit => commit.contract?.classification === "v1-valid"
    );
    fields = selected?.contract?.fields;
  }
  if (fields) {
    // Validation is clipped for display. Only fixed labels may cross from the full evidence.
    if (/(?:보드|실기|장비|실물|하드웨어)[ \t]*(?:시험|검증|테스트|확인)(?:은|을|는|를)?[ \t]*(?:미실시|미수행|생략|하지 않|안 했|수행하지 않|진행하지 않)/.test(fields.Validation)) {
      notes.push("실기 미검증 항목 있음");
    }
    if (/실패|미복구|미완료/.test(fields["Impact and risks"])) notes.push("실패·제약 관련 기록 있음");
  }
  return notes.length ? "〔검토용 " + notes.join(" / ") + "〕" : "";
}

// Let the collector decide whether this is a conventional subject. It retains
// the optional repository prefix and removes only the type and scope.
function commitScope(item) {
  const subject = item?.split("\n", 1)[0];
  if (!subject) return null;
  const match = subject.match(/^(?:[A-Za-z0-9_.-]+:\s*)?([a-z]+\s*\(([^)]+)\)!?\s*:\s*)/i);
  if (!match || subject.length - stripTypePrefix(subject).length !== match[1].length) return null;
  return match[2];
}

// A rewritten Git history can leave a PR review as a separate commit. Never
// infer its order from the array position or from a PR number alone.
function earlierReview(record, records) {
  const hash = record.commit?.hash;
  if (!record.owner || !record.repository || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) return false;
  const review = record.renderedItem.match(/\n  ↳ 목적: PR #(\d+) 리뷰/);
  const scope = commitScope(record.renderedItem);
  if (!review || !scope) return false;
  const merges = records.filter(other => other.owner === record.owner
    && other.repository === record.repository && other.category === record.category
    && other.mergedAt && commitScope(other.renderedItem) === scope);
  const original = merges.find(other => other.number === Number(review[1]));
  // A later merge in the same scope may be unrelated. Require GitHub membership.
  return original && merges.some(other => Date.parse(other.mergedAt) > Date.parse(original.mergedAt)
    && Array.isArray(other.coveredCommitShas) && other.coveredCommitShas.includes(hash));
}

// Match the whole rendered entry before fact substitution. Never add metadata to the
// snapshot or validation source, and never guess between identical entries.
function projectTeamChanges(snapshot, config) {
  const omittedLines = new Set();
  const labels = new Map();
  const projection = { omittedLines, labels };
  const records = snapshot.sources?.git?.changeEvidence?.records;
  if (!Array.isArray(records) || !records.length) return projection;
  const lines = snapshot.rawContent.split("\n");
  const categories = Object.values(config.categories || {});
  const etcRoot = config.categories?.etc?.parent;
  const automation = config.displayNames?.automation || "automation";
  const repos = { ...config.unavailableRepos, ...config.repos };
  const translation = { translationRules: config.translationRules || [] };
  const entries = new Map();
  function register(root, group, item, record) {
    const key = JSON.stringify([root, group, item]);
    entries.set(key, entries.has(key) ? null : record);
  }
  for (const record of records) {
    const root = config.categories?.[record.category]?.parent;
    if (!root || !record.renderedItem) continue;
    const item = stripTypePrefix(record.renderedItem.trim());
    if (record.category === "etc") {
      const repo = record.id?.match(/^git:([^:]+):commit:/)?.[1]
        || Object.keys(repos).find(name => {
          const def = repos[name];
          return def.category === "etc" && (def.githubRepo || name) === record.repository
            && (!def.githubOwner || def.githubOwner === record.owner);
        }) || record.repository;
      register(root, config.displayNames?.[repo] || repo, item, record);
    } else {
      const translated = translateLine(item, translation);
      const label = config.categories[record.category].label;
      if (label) register(root, label, translated, record);
      // Flat snapshots have no subcategory, so collisions there remain ambiguous.
      register(root, null, translated, record);
      // Only the actual ETC automation group can own redirected workflow items.
      if (etcRoot) register(etcRoot, automation, item, record);
    }
  }
  let root, group;
  const matched = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("- ")) {
      root = lines[i].slice(2).trim();
      group = null;
    }
    if (root && lines[i].startsWith("  - ")) {
      const label = lines[i].slice(4).trim();
      // A flat Git title can equal a category label. Template headings own a
      // nested bullet, even when the collector emits its empty placeholder.
      let next = i + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      const hasChildren = /^[ ]{4,}-[ \t]/.test(lines[next] || "");
      if (root === etcRoot || (hasChildren && categories.some(c => c.parent === root && c.label === label))) {
        group = label;
        continue;
      }
      group = null;
    }
    const bullet = lines[i].match(/^\s+- (.+)$/);
    if (!root || !bullet) continue;
    let item = bullet[1];
    let end = i + 1;
    while (/^\s+↳/.test(lines[end])) item += "\n" + lines[end++];
    const record = entries.get(JSON.stringify([root, group, item]));
    // Undefined means a non-Git item. Null marks a collision at this emitted key.
    if (record === undefined) continue;
    if (record === null || matched.has(record)) {
      throw Object.assign(new Error(`팀 요약 원문 ${i + 1}행의 변경 출처를 하나로 확정할 수 없습니다.`), {
        code: "TEAM_CHANGE_AMBIGUOUS",
      });
    }
    matched.add(record);
    if (earlierReview(record, records)) {
      for (let line = i; line < end; line++) omittedLines.add(line);
      continue;
    }
    // An issue describes intended scope, not necessarily the merged behavior.
    if (record.usedEvidence?.includes("linked_issue") && /^  ↳ 목적:/.test(lines[i + 1])) {
      omittedLines.add(i + 1);
    }
    const label = reviewLabel(record);
    if (label) labels.set(i, label);
  }
  return projection;
}

function annotateTeamChanges(annotated, snapshot, config, projection = projectTeamChanges(snapshot, config)) {
  const output = annotated.split("\n");
  if (output.length !== snapshot.rawContent?.split("\n").length) {
    throw Object.assign(new Error("팀 요약 원문과 주석 입력의 줄 수가 일치하지 않습니다."), {
      code: "TEAM_CHANGE_LINE_MISMATCH",
    });
  }
  for (const line of projection.omittedLines) output[line] = "";
  for (const [line, label] of projection.labels) output[line] += " " + label;
  return output.join("\n");
}

module.exports = { annotateTeamChanges, projectTeamChanges, buildReportCatalog, validateReportWithTeamContext };
