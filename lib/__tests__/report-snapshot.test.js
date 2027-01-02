const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { collectSnapshot, loadSnapshot } = require("../report-snapshot");
const { sealSnapshot, writeJsonAtomic } = require("../report-artifact");
const { mergeItemsIntoAutoContent } = require("../merger");
const { blocksToMd } = require("../notion-blocks-to-md");
const { dateRange } = require("../report-range");

function configFor(outputDir) {
  return {
    env: {
      outputDir,
      forceCollect: false,
      allowPartialSnapshot: false,
      presentationNoteThreshold: 5,
      snapshotPath: "",
    },
    sources: {
      git: { enabled: true },
      notion: { enabled: false },
      session: { enabled: true },
    },
  };
}

function fakeDeps(counter) {
  const start = new Date(2026, 6, 8, 6, 0, 0, 0);
  const end = new Date(2026, 6, 15, 5, 59, 59, 999);
  return {
    dateRange: () => ({
      start,
      end,
      startDate: "2026-07-08T06:00:00",
      endDate: "2026-07-15T05:59:59",
      startInclusive: start.toISOString(),
      endExclusive: new Date(end.getTime() + 1).toISOString(),
    }),
    collectAll: async () => {
      counter.git += 1;
      return { "{{ETC_KO}}": "  - collected" };
    },
    collectSessionItems: () => {
      counter.session += 1;
      return [];
    },
    collectNotionItems: async () => [],
    collectPageUpdates: async () => ({ items: [], skipped: [] }),
    mergeItemsIntoAutoContent: (git) => git,
    buildContent: (_date, autoContent) => `HEADER\n${autoContent["{{ETC_KO}}"]}\n`,
    classifyPresentationNotes: () => [],
  };
}

test("sealed snapshot is reused without recollecting", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-collect-"));
  const counter = { git: 0, session: 0 };
  try {
    const config = configFor(dir);
    const meetingDate = new Date(2026, 6, 15);
    const first = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    const second = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });

    assert.strictEqual(first.snapshot.status, "sealed");
    assert.strictEqual(second.reused, true);
    assert.strictEqual(first.snapshot.contentHash, second.snapshot.contentHash);
    assert.deepStrictEqual(counter, { git: 1, session: 1 });
    assert.strictEqual(loadSnapshot(config, meetingDate).snapshot.contentHash, first.snapshot.contentHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Git collection receives the absolute bounds of the Wednesday cutoff", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-collect-cutoff-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const deps = fakeDeps({ git: 0, session: 0 });
  deps.dateRange = date => dateRange(date, {});
  let gitBounds;
  deps.collectAll = async (_config, start, end) => {
    gitBounds = [start, end];
    return { "{{ETC_KO}}": "  - collected" };
  };

  const { snapshot } = await collectSnapshot(configFor(dir), new Date(2026, 11, 9), { deps });
  assert.strictEqual(snapshot.status, "sealed");
  assert.deepStrictEqual(gitBounds, [
    "2026-12-01T21:00:00.000Z",
    "2026-12-08T20:59:59.999Z",
  ]);
  assert.strictEqual(snapshot.range.startInclusive, gitBounds[0]);
  assert.strictEqual(snapshot.range.displayStart, "2026-12-02T06:00:00");
});

test("snapshot reuse is bound to GitHub evidence activation and every available target", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-github-evidence-contract-"));
  const counter = { git: 0, session: 0 };
  try {
    const config = configFor(dir);
    config.env.githubOwner = "acme";
    config.env.githubToken = "";
    config.repos = {
      camera: {
        includeCommitBody: false,
        githubRepo: "camera-v2",
      },
    };
    const meetingDate = new Date(2026, 6, 15);
    const deps = fakeDeps(counter);

    const disabled = await collectSnapshot(config, meetingDate, { deps });
    assert.strictEqual(disabled.snapshot.securityContracts.githubChangeEvidenceEnabled, false);
    assert.deepStrictEqual(disabled.snapshot.securityContracts.githubChangeEvidenceTargets, [{
      sourceRepository: "camera",
      owner: "acme",
      repository: "camera-v2",
    }]);

    config.env.githubToken = "test-token";
    assert.throws(
      () => loadSnapshot(config, meetingDate),
      error => error.code === "SNAPSHOT_SECURITY_CONTRACT_MISSING"
    );
    const enabled = await collectSnapshot(config, meetingDate, { deps });
    assert.strictEqual(enabled.reused, false);
    assert.strictEqual(enabled.snapshot.securityContracts.githubChangeEvidenceEnabled, true);

    config.repos.pimApplication = {
      includeCommitBody: false,
      githubOwner: "platform",
      githubRepo: "pim-app",
    };
    assert.throws(
      () => loadSnapshot(config, meetingDate),
      error => error.code === "SNAPSHOT_SECURITY_CONTRACT_MISSING"
    );
    const expanded = await collectSnapshot(config, meetingDate, { deps });
    assert.strictEqual(expanded.reused, false);
    assert.deepStrictEqual(expanded.snapshot.securityContracts.githubChangeEvidenceTargets, [
      { sourceRepository: "camera", owner: "acme", repository: "camera-v2" },
      { sourceRepository: "pimApplication", owner: "platform", repository: "pim-app" },
    ]);
    assert.deepStrictEqual(counter, { git: 3, session: 3 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("snapshot reuse is bound to the exact commit-body repository set", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-commit-body-contract-"));
  const counter = { git: 0, session: 0 };
  try {
    const config = configFor(dir);
    config.repos = { camera: { includeCommitBody: false } };
    const meetingDate = new Date(2026, 6, 15);
    const deps = fakeDeps(counter);
    deps.collectAll = async () => {
      counter.git += 1;
      return counter.git === 1 ? {} : { "{{ETC_KO}}": "  - collected" };
    };

    const subjectOnly = await collectSnapshot(config, meetingDate, { deps });
    assert.deepStrictEqual(subjectOnly.snapshot.sources.git.data, {});
    assert.deepStrictEqual(subjectOnly.snapshot.securityContracts.commitBodyRepositories, []);

    config.repos.camera.includeCommitBody = true;
    const enabled = await collectSnapshot(config, meetingDate, { deps });
    assert.strictEqual(enabled.reused, false);
    assert.deepStrictEqual(enabled.snapshot.securityContracts.commitBodyRepositories, ["camera"]);

    config.repos.pimApplication = { includeCommitBody: true };
    const expanded = await collectSnapshot(config, meetingDate, { deps });
    assert.strictEqual(expanded.reused, false);
    assert.deepStrictEqual(
      expanded.snapshot.securityContracts.commitBodyRepositories,
      ["camera", "pimApplication"]
    );

    config.repos.camera.includeCommitBody = false;
    config.repos.pimApplication.includeCommitBody = false;
    assert.throws(
      () => loadSnapshot(config, meetingDate),
      error => error.code === "SNAPSHOT_SECURITY_CONTRACT_MISSING"
    );
    const disabled = await collectSnapshot(config, meetingDate, { deps });
    assert.strictEqual(disabled.reused, false);
    assert.deepStrictEqual(disabled.snapshot.securityContracts.commitBodyRepositories, []);
    assert.deepStrictEqual(counter, { git: 4, session: 4 });
    assert.deepStrictEqual(
      fs.readdirSync(dir).filter(name => /\.[0-9a-f]{12}\.snapshot\.json$/.test(name)),
      []
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy snapshots are not reused when commit body credential scanning is enabled", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-legacy-security-contract-"));
  const secret = "legacy-snapshot-secret-123";
  try {
    const config = configFor(dir);
    config.repos = { camera: { includeCommitBody: true } };
    const meetingDate = new Date(2026, 6, 15);
    const snapshotPath = path.join(dir, "report-2026-07-15.snapshot.json");
    writeJsonAtomic(snapshotPath, sealSnapshot({
      collectedAt: "2026-07-15T06:00:00.000Z",
      meetingDate: "2026-07-15",
      status: "sealed",
      failures: [],
      warnings: [],
      sources: {
        git: {
          status: "success",
          count: 1,
          data: { "{{ETC_KO}}": `  - 변경: GITHUB_TOKEN=${secret}` },
        },
      },
      securityContracts: {
        commitBodyCredentialScan: 11,
        commitBodyRepositories: ["camera"],
      },
      autoContent: { "{{ETC_KO}}": `  - 변경: GITHUB_TOKEN=${secret}` },
      rawContent: `HEADER\n  - 변경: GITHUB_TOKEN=${secret}\n`,
      presentationCandidates: [],
    }));

    assert.throws(
      () => loadSnapshot(config, meetingDate),
      error => error.code === "SNAPSHOT_SECURITY_CONTRACT_MISSING"
        && !error.message.includes(secret)
    );

    const counter = { git: 0, session: 0 };
    const recollected = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    assert.strictEqual(recollected.reused, false);
    assert.strictEqual(recollected.snapshot.securityContracts.commitBodyCredentialScan, 32);
    assert.strictEqual(JSON.stringify(recollected.snapshot).includes(secret), false);
    assert.deepStrictEqual(counter, { git: 1, session: 1 });
    assert.deepStrictEqual(
      fs.readdirSync(dir).filter(name => /\.[0-9a-f]{12}\.snapshot\.json$/.test(name)),
      []
    );
    assert.strictEqual(loadSnapshot(config, meetingDate).snapshot.contentHash,
      recollected.snapshot.contentHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a legacy snapshot without a Git source cannot waive the credential contract", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-missing-git-contract-"));
  const secret = "legacy-no-git-secret-123";
  try {
    const config = configFor(dir);
    config.repos = { camera: { includeCommitBody: true } };
    const meetingDate = new Date(2026, 6, 15);
    const snapshotPath = path.join(dir, "report-2026-07-15.snapshot.json");
    writeJsonAtomic(snapshotPath, sealSnapshot({
      collectedAt: "2026-07-15T06:00:00.000Z",
      meetingDate: "2026-07-15",
      status: "sealed",
      failures: [],
      warnings: [],
      sources: { notion: { status: "skipped", count: 0, data: [] } },
      autoContent: { "{{ETC_KO}}": `  - ${secret}` },
      rawContent: `HEADER\n  - ${secret}\n`,
      presentationCandidates: [],
    }));

    assert.throws(
      () => loadSnapshot(config, meetingDate),
      error => error.code === "SNAPSHOT_SECURITY_CONTRACT_MISSING"
        && !error.message.includes(secret)
    );

    const counter = { git: 0, session: 0 };
    const recollected = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    assert.strictEqual(recollected.reused, false);
    assert.strictEqual(recollected.snapshot.securityContracts.commitBodyCredentialScan, 32);
    assert.strictEqual(JSON.stringify(recollected.snapshot).includes(secret), false);
    assert.deepStrictEqual(counter, { git: 1, session: 1 });
    assert.deepStrictEqual(
      fs.readdirSync(dir).filter(name => /\.[0-9a-f]{12}\.snapshot\.json$/.test(name)),
      []
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("unavailable commit-body repositories remain bound to the snapshot security contract", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-unavailable-contract-"));
  try {
    const config = configFor(dir);
    config.repos = {};
    config.unavailableRepos = {
      camera: {
        path: "/missing/camera",
        includeCommitBody: true,
        reason: ".git entry not found",
      },
    };
    const meetingDate = new Date(2026, 6, 15);
    const snapshotPath = path.join(dir, "report-2026-07-15.snapshot.json");
    writeJsonAtomic(snapshotPath, sealSnapshot({
      collectedAt: "2026-07-15T06:00:00.000Z",
      meetingDate: "2026-07-15",
      status: "sealed",
      failures: [],
      warnings: [],
      sources: {},
      autoContent: { "{{ETC_KO}}": "  - legacy evidence" },
      rawContent: "HEADER\n  - legacy evidence\n",
      presentationCandidates: [],
    }));

    assert.throws(
      () => loadSnapshot(config, meetingDate),
      error => error.code === "SNAPSHOT_SECURITY_CONTRACT_MISSING"
    );

    const counter = { git: 0, session: 0 };
    const recollected = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    assert.strictEqual(recollected.reused, false);
    assert.strictEqual(recollected.snapshot.securityContracts.commitBodyCredentialScan, 32);
    assert.deepStrictEqual(
      recollected.snapshot.securityContracts.commitBodyAvailableRepositories,
      []
    );
    assert.deepStrictEqual(
      recollected.snapshot.securityContracts.commitBodyRepositories,
      ["camera"]
    );
    assert.deepStrictEqual(counter, { git: 1, session: 1 });

    config.repos = config.unavailableRepos;
    config.unavailableRepos = {};
    const restored = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    assert.strictEqual(restored.reused, false);
    assert.deepStrictEqual(
      restored.snapshot.securityContracts.commitBodyAvailableRepositories,
      ["camera"]
    );
    assert.deepStrictEqual(counter, { git: 2, session: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("enabling Git collection invalidates a snapshot that skipped commit-body repositories", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-git-source-contract-"));
  const counter = { git: 0, session: 0 };
  try {
    const config = configFor(dir);
    config.repos = { camera: { includeCommitBody: true } };
    config.sources.git.enabled = false;
    const meetingDate = new Date(2026, 6, 15);

    const skipped = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    assert.deepStrictEqual(
      skipped.snapshot.securityContracts.commitBodyAvailableRepositories,
      []
    );
    assert.deepStrictEqual(counter, { git: 0, session: 1 });

    config.sources.git.enabled = true;
    const enabled = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    assert.strictEqual(enabled.reused, false);
    assert.deepStrictEqual(
      enabled.snapshot.securityContracts.commitBodyAvailableRepositories,
      ["camera"]
    );
    assert.deepStrictEqual(counter, { git: 1, session: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("force collection archives a changed sealed snapshot", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-recollect-"));
  try {
    const config = configFor(dir);
    const meetingDate = new Date(2026, 6, 15);
    await collectSnapshot(config, meetingDate, { deps: fakeDeps({ git: 0, session: 0 }) });

    const changedDeps = fakeDeps({ git: 0, session: 0 });
    changedDeps.collectAll = async () => ({ "{{ETC_KO}}": "  - changed" });
    const changed = await collectSnapshot(config, meetingDate, {
      forceCollect: true,
      deps: changedDeps,
    });

    assert.strictEqual(changed.reused, false);
    assert.ok(fs.readdirSync(dir).some((name) => /\.[0-9a-f]{12}\.snapshot\.json$/.test(name)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sealed Git source preserves change evidence provenance and degraded fallback status", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-change-evidence-snapshot-"));
  try {
    const config = configFor(dir);
    const meetingDate = new Date(2026, 6, 15);
    const deps = fakeDeps({ git: 0, session: 0 });
    deps.collectAll = async (_config, _start, _end, options) => {
      options.collectionContext.changeEvidence = {
        contractVersion: "v1",
        status: "degraded",
        records: [{
          id: "github:acme/camera:pull:7",
          usedEvidence: ["pull_request", "linked_issue"],
          pullRequest: {
            url: "https://github.com/acme/camera/pull/7",
            rawBody: "raw PR evidence",
          },
          issues: [{
            url: "https://github.com/acme/camera/issues/42",
            rawBody: "raw Issue evidence",
          }],
        }],
        errors: [{
          repository: "acme/camera",
          stage: "linked-issue",
          message: "GitHub linked-issue request failed (HTTP 503)",
        }],
      };
      return { "{{ETC_KO}}": "  - collected" };
    };

    const result = await collectSnapshot(config, meetingDate, { deps });

    assert.strictEqual(result.snapshot.status, "sealed");
    assert.strictEqual(result.snapshot.sources.git.changeEvidence.status, "degraded");
    assert.strictEqual(
      result.snapshot.sources.git.changeEvidence.records[0].pullRequest.rawBody,
      "raw PR evidence"
    );
    assert.strictEqual(
      result.snapshot.sources.git.changeEvidence.records[0].issues[0].rawBody,
      "raw Issue evidence"
    );
    assert.ok(result.snapshot.warnings.some(warning => warning.includes("degraded mode")));
    assert.strictEqual(loadSnapshot(config, meetingDate).snapshot.contentHash,
      result.snapshot.contentHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("partial snapshot is recollected automatically instead of being reused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-partial-"));
  const counter = { git: 0, session: 0 };
  try {
    const config = configFor(dir);
    const meetingDate = new Date(2026, 6, 15);
    const failedDeps = fakeDeps(counter);
    failedDeps.collectAll = async () => {
      counter.git += 1;
      throw new Error("temporary git failure");
    };
    await collectSnapshot(config, meetingDate, { deps: failedDeps });
    config.env.allowPartialSnapshot = true;
    assert.strictEqual(loadSnapshot(config, meetingDate).snapshot.status, "partial");
    config.env.allowPartialSnapshot = false;

    const recovered = await collectSnapshot(config, meetingDate, { deps: fakeDeps(counter) });
    assert.strictEqual(recovered.snapshot.status, "sealed");
    assert.strictEqual(recovered.reused, false);
    assert.strictEqual(counter.git, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("explicit Notion API key reaches the collector and day precision is warned", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-notion-key-"));
  try {
    const config = configFor(dir);
    config.sources.notion.enabled = true;
    config.sources.session.enabled = false;
    let receivedKey;
    const deps = fakeDeps({ git: 0, session: 0 });
    deps.collectNotionItems = async (_config, _start, _end, apiKey) => {
      receivedKey = apiKey;
      return [{ sourceDb: "decisionLog", timePrecision: "day", date: "2026-07-15" }];
    };
    const result = await collectSnapshot(config, new Date(2026, 6, 15), {
      deps,
      notionApiKey: "test-notion-key",
    });

    assert.strictEqual(receivedKey, "test-notion-key");
    assert.ok(result.snapshot.warnings.some((warning) => warning.includes("Notion date 속성")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("presentation schema warnings survive sealing and reuse without making healthy Notion reads fail", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-presentation-schema-"));
  try {
    const config = configFor(dir);
    config.sources.notion.enabled = true;
    config.sources.session.enabled = false;
    const warning = "[issue][WARN] PRESENTATION_TAG_OPTION_MISSING: tags에 발표노트 옵션이 없습니다.";
    let collections = 0;
    const deps = fakeDeps({ git: 0, session: 0 });
    deps.collectNotionItems = async (_config, _start, _end, _apiKey, { onWarning } = {}) => {
      collections += 1;
      if (onWarning) onWarning(warning);
      return [];
    };
    const meetingDate = new Date(2026, 6, 15);
    const first = await collectSnapshot(config, meetingDate, { deps, notionApiKey: "fixture-key" });
    assert.strictEqual(first.snapshot.sources.notion.status, "success");
    assert.strictEqual(first.snapshot.status, "sealed");
    assert.ok(first.snapshot.warnings.includes(warning));
    const second = await collectSnapshot(config, meetingDate, { deps, notionApiKey: "fixture-key" });
    assert.strictEqual(second.reused, true);
    assert.strictEqual(collections, 1);
    assert.ok(loadSnapshot(config, meetingDate).snapshot.warnings.includes(warning));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("depth 3 snapshots preserve source-grounded cause, fix, and verification details", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-notion-briefing-"));
  try {
    const config = configFor(dir);
    config.env.reportDepth = 3;
    config.sources.git.enabled = false;
    config.sources.notion.enabled = true;
    config.sources.session.enabled = false;
    config.categories = { pimDriverCam: { templateKey: "CAMERA" } };
    config.reportFilter = {};
    const deps = fakeDeps({ git: 0, session: 0 });
    deps.collectNotionItems = async () => [{
      source: "notion",
      sourceDb: "knowledgeBase",
      sourceId: "notion:camera-page",
      pageId: "camera-page",
      category: "pimDriverCam",
      report: "pim-driver-cam",
      title: "360p@120 듀얼와이드 실패",
      summary: "듀얼와이드 쌍은 하나의 CSI/GMSL 링크를 공유해 같은 exp_time 으로 돌아야 한다. 갈리면 fps>30 에서 합성이 깨진다 — 두 ISP 는 119fps 정상인데 CSI2 만 8~14%. ae_on 비대칭은 그 갈림을 만드는 경로.",
      timestamp: "2026-07-10T00:00:00.000Z",
      date: "2026-07-10",
      tags: ["max9296"],
    }];
    deps.classifyPresentationNotes = items => items.map(item => ({
      pageId: item.pageId,
      title: item.title,
      summary: item.summary,
      candidate: true,
    }));
    deps.fetchPageMarkdown = async () => [
      "> 이전 분석은 폐기한다.",
      "**두 AP1302의 노출값**이 갈리면서 와이드 프레임 합성이 실패했다.",
      "",
      "## 수정 (max9296 PR #66)",
      "노출 시드를 쌍 단위로 결정한다.",
      "- **게이트**: 두 채널이 모두 자동 노출일 때만 시드를 건너뛴다.",
      "- 주소: dual에서는 0x3c broadcast를 사용한다.",
      "```nft",
      "set allowed4 { type ipv4_addr; flags interval; }",
      "```",
      "## 실기 검증:",
      blocksToMd([{
        type: "paragraph",
        paragraph: { rich_text: [{ plain_text: "실기 검증:", annotations: {} }] },
      }, {
        type: "code",
        code: {
          language: "markdown",
          rich_text: [{
            plain_text: "```js\nconst example = 1;\n```\n## 검증\n- 실행하지 않은 예시 결과",
            annotations: {},
          }],
        },
      }]),
      "| 갈래 | 수정 전 | 수정 후 |",
      "| --- | --- | --- |",
      "| ae_on 비대칭 | 10.1 / 11.3 | 112.3 / 112.6 (4/4) |",
    ].join("\n");
    deps.mergeItemsIntoAutoContent = mergeItemsIntoAutoContent;
    deps.buildContent = (_date, autoContent, _config, emittedBlocks) => {
      const block = autoContent["{{CAMERA}}"];
      emittedBlocks["{{CAMERA}}"] = { offset: 3, length: block.split("\n").length };
      return [
        "#### 조현우",
        "- PIM",
        "  - Camera Driver",
        block,
        "",
      ].join("\n");
    };

    const result = await collectSnapshot(config, new Date(2026, 6, 15), {
      deps,
      notionApiKey: "test-notion-key",
    });

    assert.deepStrictEqual(result.snapshot.sources.notion.data[0].briefing, {
      cause: "듀얼와이드 쌍은 하나의 CSI/GMSL 링크를 공유해 같은 exp_time 으로 돌아야 한다. ae_on 비대칭은 그 갈림을 만드는 경로. 갈리면 fps>30 에서 합성이 깨진다 — 두 ISP 는 119fps 정상인데 CSI2 만 8~14%.",
      fix: "노출 시드를 쌍 단위로 결정한다. 게이트: 두 채널이 모두 자동 노출일 때만 시드를 건너뛴다. 주소: dual에서는 0x3c broadcast를 사용한다.",
      verification: "ae_on 비대칭: 수정 전 10.1 / 11.3 → 수정 후 112.3 / 112.6 (4/4)",
    });
    assert.match(result.snapshot.rawContent, /↳ 원인: 듀얼와이드 쌍은 .* 같은 exp_time .* ae_on 비대칭/);
    assert.match(result.snapshot.rawContent, /↳ 수정: 노출 시드를 쌍 단위로 결정한다/);
    assert.match(result.snapshot.rawContent, /↳ 검증: ae_on 비대칭: 수정 전 10\.1/);
    assert.ok(Object.values(result.snapshot.sources.notion.data[0].briefing)
      .every(detail => detail.length <= 220));
    assert.doesNotMatch(result.snapshot.rawContent, /\*\*/);
    assert.doesNotMatch(result.snapshot.rawContent, /set allowed4/);
    assert.doesNotMatch(result.snapshot.rawContent, /실행하지 않은 예시 결과|const example/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("droppedEvidence is sealed into the snapshot hash without making it partial", async () => {
  const dropped = [{ source: "git_commit", repo: "camera", ref: "0123456789ab", kind: "credential_assignment" }];
  const hashes = [];
  for (const droppedEvidence of [undefined, dropped, [{ ...dropped[0], ref: "ba9876543210" }]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-dropped-evidence-"));
    try {
      const deps = fakeDeps({ git: 0, session: 0 });
      deps.collectAll = async (_config, _start, _end, options) => {
        if (droppedEvidence) options.collectionContext.droppedEvidence = droppedEvidence;
        return { "{{ETC_KO}}": "  - collected" };
      };
      const { snapshot } = await collectSnapshot(configFor(dir), new Date(2026, 6, 15), { deps });
      assert.strictEqual(snapshot.status, "sealed");
      assert.deepStrictEqual(snapshot.failures, []);
      assert.deepStrictEqual(snapshot.droppedEvidence, droppedEvidence || []);
      assert.strictEqual(snapshot.securityContracts.commitBodyCredentialScan, 32);
      hashes.push(snapshot.contentHash);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.strictEqual(new Set(hashes).size, 3);
});

test("credential-drop warnings cover collection, sealed reuse and snapshot consumers", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-drop-warnings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
  const dropped = [
    { source: "git_commit", repo: "camera", ref: "0123456789ab", kind: "credential_assignment" },
    { source: "pull_request", repo: "camera", ref: "acme/camera#12", kind: "github_token" },
    { source: "issue", repo: "camera", ref: "acme/camera#13", kind: "credential" },
  ];
  const counter = { git: 0, session: 0 };
  const deps = fakeDeps(counter);
  const originalCollect = deps.collectAll;
  deps.collectAll = async (config, start, end, options) => {
    options.collectionContext.droppedEvidence = dropped;
    return originalCollect(config, start, end, options);
  };
  const config = configFor(dir);
  const date = new Date(2026, 6, 15);
  const first = await collectSnapshot(config, date, { deps });
  const bytes = fs.readFileSync(first.snapshotPath);
  const assertWarnings = () => {
    assert.strictEqual(warnings.length, 3);
    assert.deepStrictEqual(warnings.map(line => JSON.parse(line.slice(line.indexOf("{")))), dropped);
  };
  assertWarnings();
  warnings.length = 0;
  assert.strictEqual((await collectSnapshot(config, date, { deps })).reused, true);
  assertWarnings();
  warnings.length = 0;
  assert.strictEqual(loadSnapshot(config, date).snapshot.contentHash, first.snapshot.contentHash);
  assertWarnings();
  assert.strictEqual(counter.git, 1);
  assert.deepStrictEqual(fs.readFileSync(first.snapshotPath), bytes);
});

test("credential-drop warning projection excludes secrets and unselected fields", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-drop-warning-security-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
  const secret = "ghp_" + "A".repeat(36);
  const dropped = [
    { source: "git_commit", repo: "camera", ref: "0123456789ab", kind: "credential_assignment",
      message: "PRIVATE_MESSAGE", evidence: "PRIVATE_EVIDENCE" },
    { source: "issue", repo: secret, ref: `acme/${secret}#12`, kind: "credential",
      body: "PRIVATE_BODY" },
    { source: "git_commit\nPRIVATE_SOURCE", repo: "camera\nPRIVATE_REPO",
      ref: "123456789:PRIVATE_TOKEN", kind: "PRIVATE_KIND" },
  ];
  const deps = fakeDeps({ git: 0, session: 0 });
  deps.collectAll = async (_config, _start, _end, options) => {
    options.collectionContext.droppedEvidence = dropped;
    return { "{{ETC_KO}}": "  - safe activity" };
  };
  const config = configFor(dir);
  const date = new Date(2026, 6, 15);
  const { snapshot } = await collectSnapshot(config, date, { deps });
  assert.strictEqual(snapshot.status, "sealed");
  assert.deepStrictEqual(snapshot.droppedEvidence, dropped);
  assert.strictEqual(warnings.length, 3);
  const output = warnings.join("\n");
  assert.ok(!output.includes(secret));
  assert.doesNotMatch(output, /PRIVATE_|message|evidence":|body":/);
  for (const line of warnings) {
    const entry = JSON.parse(line.slice(line.indexOf("{")));
    assert.deepStrictEqual(Object.keys(entry), ["source", "repo", "ref", "kind"]);
  }
  warnings.length = 0;
  loadSnapshot(config, date);
  assert.strictEqual(warnings.length, 3);
  assert.ok(!warnings.join("\n").includes(secret));
  assert.doesNotMatch(warnings.join("\n"), /PRIVATE_/);
});

test("empty credential drops do not emit warnings", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-drop-warning-empty-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
  const config = configFor(dir);
  const date = new Date(2026, 6, 15);
  const deps = fakeDeps({ git: 0, session: 0 });
  await collectSnapshot(config, date, { deps });
  await collectSnapshot(config, date, { deps });
  loadSnapshot(config, date);
  assert.deepStrictEqual(warnings, []);
});

test("the new scan contract rejects and recollects a valid version-31 snapshot", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-scan-v31-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = configFor(dir);
  const date = new Date(2026, 6, 15);
  const counter = { git: 0, session: 0 };
  const deps = fakeDeps(counter);
  const first = await collectSnapshot(config, date, { deps });
  const old = sealSnapshot({ ...first.snapshot, securityContracts: {
    ...first.snapshot.securityContracts, commitBodyCredentialScan: 31,
  } });
  writeJsonAtomic(first.snapshotPath, old);
  const bytes = fs.readFileSync(first.snapshotPath);
  assert.throws(() => loadSnapshot(config, date), error => error.code === "SNAPSHOT_SECURITY_CONTRACT_MISSING");
  assert.deepStrictEqual(fs.readFileSync(first.snapshotPath), bytes);
  const recollected = await collectSnapshot(config, date, { deps });
  assert.strictEqual(recollected.reused, false);
  assert.strictEqual(counter.git, 2);
  assert.strictEqual(recollected.snapshot.securityContracts.commitBodyCredentialScan, 32);
});

test("the current scan contract covers Telegram and runtime credential aliases", () => {
  const { assertSafeCommitEvidence } = require("../collector");
  for (const name of ["TELEGRAM_BOT_TOKEN", "apiKey", "githubToken", "slackBotToken", "bot_token"]) {
    assert.throws(() => assertSafeCommitEvidence(`${name}=fixture-credential`),
      error => error.code === "COMMIT_BODY_CREDENTIAL_DETECTED");
  }
});

// 기존 페이지에 이어 쓴 내용(#269). 지금 수집이 모두 끝난 뒤에 더하고, 더하지 못해도 지금 수집은 그대로 남는다.
async function collectWithUpdates(t, collectPageUpdates, { references } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-page-updates-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = configFor(dir);
  config.env.reportDepth = 3;
  config.sources = { git: { enabled: false }, session: { enabled: false }, notion: { enabled: true, reportReferences: references } };
  config.categories = { pimApp: { templateKey: "APP" } };
  const order = [];
  const deps = fakeDeps({ git: 0, session: 0 });
  Object.assign(deps, {
    mergeItemsIntoAutoContent,
    collectNotionItems: async () => [{
      source: "notion", sourceDb: "knowledgeBase", sourceId: "notion:new-page", pageId: "new-page", category: "pimApp",
      title: "새 글", summary: "새로 정리했다.", timestamp: "2026-07-10T00:00:00.000Z", date: "2026-07-10",
    }],
    classifyPresentationNotes: (items) => { order.push("candidates"); return items.map(({ pageId }) => ({ pageId, candidate: true })); },
    fetchPageMarkdown: async (_env, pageId) => { order.push(`body ${pageId}`); return "본문"; },
    fetchNotionPage: async () => assert.fail("기존 페이지의 자료 링크를 조회했다"),
    collectPageUpdates: async (...args) => { order.push("updates"); return collectPageUpdates(...args); },
    buildContent: (_date, autoContent, _config, emittedBlocks) => {
      const block = autoContent["{{APP}}"];
      emittedBlocks["{{APP}}"] = { offset: 1, length: block.split("\n").length };
      return `#### 작성자\n${block}\n`;
    },
  });
  const { snapshot } = await collectSnapshot(config, new Date(2026, 6, 15), { deps, notionApiKey: "fixture-key" });
  return { snapshot, order };
}

const existingItem = {
  source: "notion", sourceDb: "knowledgeBase", sourceId: "notion:22222222-2222-4222-8222-222222222222", pageId: "22222222-2222-4222-8222-222222222222",
  category: "pimApp", title: "녹화 지식 (기존 페이지에 추가)", summary: "2026-07-11 추가: 8시간 녹화 통과",
  timestamp: "2026-07-11T00:00:00.000Z", date: "2026-07-11", tags: ["발표노트"],
  existingPage: { createdAt: "2026-06-01T00:00:00.000Z", changedText: "### 2026-07-11 보강 — 8시간 녹화 통과" },
};

test("an addition to an older page joins the report only after everything collected today", async (t) => {
  let asked;
  const skipped = [{ db: "projects", reason: "읽지 못했다 (HTTP 503)" }];
  const { snapshot, order } = await collectWithUpdates(t, async (_config, start, end, key, { knownIds }) => {
    asked = { start, end, key, knownIds: [...knownIds] };
    return { items: [existingItem], skipped };
  }, { references: [{ sourceId: existingItem.sourceId, referencePageId: "33333333-3333-4333-8333-333333333333", label: "자료", audience: "team" }] });
  assert.strictEqual(snapshot.status, "sealed");
  assert.deepStrictEqual(asked, { start: snapshot.range.startInclusive, end: new Date(Date.parse(snapshot.range.endExclusive) - 1).toISOString(), key: "fixture-key", knownIds: ["new-page"] });
  assert.deepStrictEqual(order, ["candidates", "body new-page", "updates"]);
  assert.deepStrictEqual(snapshot.presentationCandidates.map((c) => c.pageId), ["new-page"]);
  assert.deepStrictEqual(snapshot.sources.notion.data[1], existingItem);
  assert.match(snapshot.rawContent, /- \[Notion\] 녹화 지식 \(기존 페이지에 추가\)\n\s+↳ 출처 요약: 2026-07-11 추가: 8시간 녹화 통과/);
  assert.deepStrictEqual(snapshot.skippedPageUpdates, skipped);
});

test("a lookup for additions that fails everywhere leaves today's collection sealed and complete", async (t) => {
  const { collectPageUpdates } = require("../notion-page-changes");
  const { snapshot } = await collectWithUpdates(t, (config, start, end, key, options) => collectPageUpdates(config, start, end, key, {
    ...options, wait: async () => {}, fetchImpl: async () => { throw new TypeError("fetch failed"); },
  }));
  assert.strictEqual(snapshot.status, "sealed");
  assert.deepStrictEqual(snapshot.failures, []);
  assert.deepStrictEqual(snapshot.sources.notion.data.map((i) => i.pageId), ["new-page"]);
  assert.deepStrictEqual(snapshot.skippedPageUpdates.map(({ db, reason }) => [db, reason]),
    ["projects", "decisionLog", "knowledgeBase", "references"].map((db) => [db, "읽지 못했다 (TypeError)"]));
});
