const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  assertPublishable,
  assertWeeklyProfile,
  resolveOpenIssueVerifierOptions,
  isPublishable,
  resolveRunMeetingDate,
  runGenerate,
  runUpdate,
  writeGenerationStateIfOwned,
} = require("../../index");
const {
  buildGenerationStatePath,
  sealSnapshot,
  writeJsonAtomic,
} = require("../report-artifact");
const { holdFileLock } = require("./helpers/report-run-fixture");

test("prune mode is dry-run by default and deletes only with PRUNE_APPLY=1", (t) => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-prune-mode-"));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  const attemptId = "11111111-1111-4111-8111-111111111111";
  const runDir = path.join(outputDir, "runs", "2026-05-01", attemptId);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "state.json"), JSON.stringify({
    schemaVersion: 2,
    attemptId,
    meetingDate: "2026-05-01",
    startedAt: "2026-05-01T00:00:00.000Z",
    status: "complete",
  }, null, 2) + "\n");
  const indexPath = path.resolve(__dirname, "../../index.js");
  const baseEnv = {
    ...process.env,
    MODE: "prune",
    OUTPUT_DIR: outputDir,
    RUN_ARTIFACT_RETENTION_DAYS: "90",
  };

  const preview = spawnSync(process.execPath, [indexPath], {
    cwd: path.resolve(__dirname, "../.."),
    env: { ...baseEnv, PRUNE_APPLY: "0" },
    encoding: "utf8",
  });
  assert.strictEqual(preview.status, 0, preview.stderr);
  assert.match(
    preview.stdout,
    /\[prune\] mode=dry-run retentionDays=90 examined=1 eligible=1 deleted=0 skipped=0 errors=0/
  );
  assert.strictEqual(fs.existsSync(runDir), true);

  const apply = spawnSync(process.execPath, [indexPath], {
    cwd: path.resolve(__dirname, "../.."),
    env: { ...baseEnv, PRUNE_APPLY: "1" },
    encoding: "utf8",
  });
  assert.strictEqual(apply.status, 0, apply.stderr);
  assert.match(
    apply.stdout,
    /\[prune\] mode=apply retentionDays=90 examined=1 eligible=1 deleted=1 skipped=0 errors=0/
  );
  assert.strictEqual(fs.existsSync(runDir), false);
});

test("weekly prepare profile is exact while generic modes retain their existing defaults", () => {
  const env = {
    aiSummarize: true,
    aiProvider: "codex",
    aiModel: "gpt-5.6-sol",
    aiEffort: "low",
    aiGenerationMethod: "source_selection",
    aiGenerationScope: "whole",
    sourceSelectionFallback: true,
    reportDepth: 3,
    validationMode: "block",
    validationOverride: false,
    presentationNoteMode: "suggest",
  };
  assert.doesNotThrow(() => assertWeeklyProfile({ env }, "weekly-prepare"));
  assert.doesNotThrow(() => assertWeeklyProfile({ env: { ...env, reportDepth: 2 } }, "weekly-prepare"));
  assert.doesNotThrow(() => assertWeeklyProfile({}, "generate"));

  for (const [field, value] of Object.entries({
    aiSummarize: false,
    aiProvider: "gemini",
    aiModel: "other-model",
    aiEffort: "medium",
    aiGenerationMethod: "freeform",
    aiGenerationScope: "project",
    sourceSelectionFallback: false,
    reportDepth: 4,
    validationMode: "warn",
    validationOverride: true,
    presentationNoteMode: "tagged",
  })) {
    assert.throws(
      () => assertWeeklyProfile({ env: { ...env, [field]: value } }, "weekly-prepare"),
      new RegExp(field),
      field
    );
  }
});

test("weekly prepare expects freeform only when its caller asks for the summary method", () => {
  const env = {
    aiSummarize: true,
    aiProvider: "codex",
    aiModel: "gpt-5.6-sol",
    aiEffort: "low",
    aiGenerationMethod: "source_selection",
    aiGenerationScope: "whole",
    sourceSelectionFallback: true,
    reportDepth: 3,
    validationMode: "block",
    validationOverride: false,
    presentationNoteMode: "suggest",
  };
  const freeform = { env: { ...env, aiGenerationMethod: "freeform" } };
  assert.doesNotThrow(() => assertWeeklyProfile(freeform, "weekly-prepare", { generationMethod: "freeform" }));
  assert.throws(() => assertWeeklyProfile(freeform, "weekly-prepare"), /aiGenerationMethod=source_selection/);
  assert.throws(() => assertWeeklyProfile({ env }, "weekly-prepare", { generationMethod: "freeform" }),
    /aiGenerationMethod=freeform/);
  assert.throws(() => assertWeeklyProfile({ env }, "weekly-prepare", { generationMethod: "v1" }), /generation method v1/);
});

test("weekly prepare accepts the claude profile and still pins its model", () => {
  const claudeEnv = {
    aiSummarize: true,
    aiProvider: "claude",
    aiModel: "opus",
    aiEffort: "low",
    aiGenerationMethod: "source_selection",
    aiGenerationScope: "whole",
    sourceSelectionFallback: true,
    reportDepth: 3,
    validationMode: "block",
    validationOverride: false,
    presentationNoteMode: "suggest",
  };
  assert.doesNotThrow(() => assertWeeklyProfile({ env: claudeEnv }, "weekly-prepare"));
  assert.doesNotThrow(() => assertWeeklyProfile({ env: { ...claudeEnv, reportDepth: 2 } }, "weekly-prepare"));
  assert.throws(
    () => assertWeeklyProfile({ env: { ...claudeEnv, aiModel: "gpt-5.6-sol" } }, "weekly-prepare"),
    /aiModel=opus/
  );
  assert.throws(
    () => assertWeeklyProfile({ env: { ...claudeEnv, aiModel: "sonnet" } }, "weekly-prepare"),
    /aiModel=opus/
  );
  assert.throws(
    () => assertWeeklyProfile({ env: { ...claudeEnv, aiProvider: "gemini" } }, "weekly-prepare"),
    /aiProvider=codex or claude/
  );
  // \ud504\ub85c\ud1a0\ud0c0\uc785 \uc0c1\uc18d \ud0a4\ub294 truthy \ub77c \uadf8\ub0e5 \uc870\ud68c\ud558\uba74 provider \uac00\ub4dc\ub97c \uadf8\ub0e5 \uc9c0\ub098\uac04\ub2e4.
  for (const inherited of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
    assert.throws(
      () => assertWeeklyProfile({ env: { ...claudeEnv, aiProvider: inherited } }, "weekly-prepare"),
      /aiProvider=codex or claude/,
      inherited
    );
  }
});

test("main recognizes weekly-prepare and rejects a wrong profile before collecting", (t) => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-weekly-mode-"));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  const indexPath = path.resolve(__dirname, "../../index.js");
  const result = spawnSync(process.execPath, [indexPath], {
    cwd: path.resolve(__dirname, "../.."),
    env: {
      ...process.env,
      MODE: "weekly-prepare",
      MEETING_DATE: "2026-09-16",
      OUTPUT_DIR: outputDir,
      AI_SUMMARIZE: "0",
      AI_PROVIDER: "codex",
      AI_MODEL: "gpt-5.6-sol",
      AI_EFFORT: "low",
      AI_GENERATION_METHOD: "source_selection",
      AI_GENERATION_SCOPE: "whole",
      SOURCE_SELECTION_FALLBACK: "1",
      REPORT_DEPTH: "3",
      VALIDATION_MODE: "block",
      VALIDATION_OVERRIDE: "0",
      PRESENTATION_NOTE_MODE: "suggest",
    },
    encoding: "utf8",
  });

  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /weekly-prepare requires aiSummarize=true/);
  assert.doesNotMatch(result.stderr, /Unknown MODE/);
  assert.strictEqual(fs.existsSync(path.join(outputDir, "pipeline")), false);
});

test("resolveRunMeetingDate uses the explicit meeting date", () => {
  const date = resolveRunMeetingDate({
    env: { meetingDate: "2026-07-15", wikiUrl: "", pageSuffix: "weekly", baseUrl: "http://r", projectId: "p" },
  });
  assert.strictEqual(date.getFullYear(), 2026);
  assert.strictEqual(date.getMonth(), 6);
  assert.strictEqual(date.getDate(), 15);
});

test("publish gate blocks FAIL unless explicitly overridden", () => {
  assert.throws(
    () => assertPublishable({ status: "FAIL" }, { env: { validationMode: "block", validationOverride: false } }),
    /Redmine 반영을 중단/
  );
  assert.doesNotThrow(() => assertPublishable(
    { status: "FAIL" },
    { env: { validationMode: "block", validationOverride: true } }
  ));
});

test("a publishable warning names each code once with its count", (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  const issue = (code, id) => ({ severity: "warning", code, id });
  assertPublishable({ status: "WARNING", issues: [
    issue("missing_source_id", "N0001"), issue("duplicate_source_id", "N0002"),
    issue("missing_source_id", "N0003"), issue("missing_source_id", "N0004"),
    { severity: "info", code: "note_only" },
  ] }, { env: { validationMode: "block" } });
  assert.strictEqual(warned.mock.callCount(), 1);
  assert.match(warned.mock.calls[0].arguments[0], /WARNING\(missing_source_id×3, duplicate_source_id\) — /);
});

test("schema v2 cannot override an unavailable open-status repository", () => {
  assert.throws(
    () => assertPublishable(
      {
        schemaVersion: 2,
        status: "FAIL",
        issues: [{ severity: "error", code: "open_status_repo_unavailable" }],
      },
      { env: { validationMode: "block", validationOverride: true } }
    ),
    /open_status_repo_unavailable/
  );
});

test("schema v2 cannot override a coverage catalog hash mismatch", () => {
  assert.throws(
    () => assertPublishable(
      {
        schemaVersion: 2,
        status: "FAIL",
        issues: [{ severity: "error", code: "coverage_catalog_hash_mismatch" }],
      },
      { env: { validationMode: "block", validationOverride: true } }
    ),
    /coverage_catalog_hash_mismatch/
  );
});

test("open-status DI cannot replace configured unavailable repositories", () => {
  const runGit = () => ({ ok: true, stdout: "", error: null });
  const unavailableRepos = {
    gstApp: { path: "/missing/gstApp", reason: ".git entry not found" },
  };
  const resolved = resolveOpenIssueVerifierOptions({
    unavailableRepos,
    openIssueVerifierOptions: { runGit },
  });

  assert.strictEqual(resolved.runGit, runGit);
  assert.strictEqual(resolved.unavailableRepos, unavailableRepos);
});

test("generation completion accepts matching schema v2 state", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-generation-v2-complete-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reportPath = path.join(dir, "report.md");
  const snapshot = { contentHash: "snapshot-hash" };
  writeJsonAtomic(buildGenerationStatePath(reportPath), {
    schemaVersion: 2,
    status: "complete",
    meetingDate: "2026-08-26",
    reportDepth: 2,
    snapshotHash: "snapshot-hash",
    attemptId: "11111111-1111-4111-8111-111111111111",
  });

  const { assertGenerationComplete } = require("../../index");
  const result = assertGenerationComplete(
    reportPath,
    snapshot,
    new Date("2026-08-26T00:00:00"),
    { env: { reportDepth: 2 } }
  );
  assert.strictEqual(result.state.schemaVersion, 2);
});

test("publish gate blocks an open-status claim without pickaxe evidence", () => {
  assert.throws(
    () => assertPublishable(
      { status: "WARNING", issues: [{ severity: "warning", code: "open_status_pickaxe_unavailable" }] },
      { env: { validationMode: "block", validationOverride: false } }
    ),
    /Redmine 반영을 중단/
  );
});

test("generate and update share one publishable standard", () => {
  const blockingWarning = {
    status: "WARNING",
    issues: [{ severity: "warning", code: "open_status_pickaxe_unavailable" }],
  };
  assert.strictEqual(isPublishable(blockingWarning), false);
  assert.throws(
    () => assertPublishable(
      blockingWarning,
      { env: { validationMode: "block", validationOverride: false } }
    ),
    /Redmine 반영을 중단/
  );

  assert.strictEqual(isPublishable({ status: "PASS", issues: [] }), true);
  assert.strictEqual(isPublishable({ status: "FAIL", issues: [] }), false);
  assert.strictEqual(
    isPublishable({
      status: "WARNING",
      issues: [{ severity: "warning", code: "open_status_resolution_evidence" }],
    }),
    false
  );
});

test("publish gate blocks every warning code by default", () => {
  // 새 warning code도 기본 차단이어야 한다. 검토 없이 자동 게시되면 안 된다.
  assert.throws(
    () => assertPublishable(
      { status: "WARNING", issues: [{ severity: "warning", code: "some_future_warning_code" }] },
      { env: { validationMode: "block", validationOverride: false } }
    ),
    /Redmine 반영을 중단/
  );
});

test("publish gate still blocks warnings that demand human review", () => {
  // 기준일 이후 해결 흔적이 발견됐다는 신호(AGENTS.md의 stale 미해결 방지 규율)나
  // git 확인 자체가 실패한 경우는 사람이 봐야 한다. 통과시키면 안 된다.
  for (const code of [
    "open_status_resolution_evidence",
    "open_status_git_check_failed",
    "open_status_git_pickaxe_failed",
  ]) {
    assert.throws(
      () => assertPublishable(
        { status: "WARNING", issues: [{ severity: "warning", code }] },
        { env: { validationMode: "block", validationOverride: false } }
      ),
      /Redmine 반영을 중단/,
      `${code}는 게시를 차단해야 한다`
    );
  }
});

test("update refuses a draft without a matching completed generation attempt", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-generation-gate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const meetingDate = new Date("2026-08-26T00:00:00");
  const snapshotPath = path.join(dir, "snapshot.json");
  const reportPath = path.join(dir, "report.md");
  const header = '#### <span style="color:blue">조현우</span>';
  const content = `${header}\n- 완료 항목\n`;
  const snapshot = sealSnapshot({
    collectedAt: "2026-08-26T06:05:00+09:00",
    meetingDate: "2026-08-26",
    status: "sealed",
    failures: [],
    warnings: [],
    sources: {},
    autoContent: {},
    rawContent: content,
    presentationCandidates: [],
  });
  writeJsonAtomic(snapshotPath, snapshot);
  fs.writeFileSync(reportPath, content, "utf8");
  const config = {
    env: {
      snapshotPath,
      allowPartialSnapshot: false,
      outputPath: reportPath,
      outputDir: dir,
      reportDepth: 3,
      sectionHeader: header,
      presentationNoteMode: "off",
      validationMode: "block",
      validationOverride: false,
      baseUrl: "http://127.0.0.1:9",
      projectId: "p",
      wikiUrl: "http://127.0.0.1:9/projects/p/wiki/2026-08-26_weekly",
      pageSuffix: "weekly",
    },
  };

  await assert.rejects(
    () => runUpdate(config, meetingDate),
    /generation state.*complete/
  );

  writeJsonAtomic(buildGenerationStatePath(reportPath), {
    schemaVersion: 1,
    status: "complete",
    meetingDate: "2026-08-26",
    reportDepth: 3,
    snapshotHash: "stale-snapshot",
  });
  await assert.rejects(
    () => runUpdate(config, meetingDate),
    /generation state.*snapshot\/date\/depth/
  );
});

test("generate records a completed attempt for the matching snapshot", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-generation-complete-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const meetingDate = new Date("2026-08-26T00:00:00");
  const snapshotPath = path.join(dir, "snapshot.json");
  const reportPath = path.join(dir, "report.md");
  const header = '#### <span style="color:blue">조현우</span>';
  const content = `${header}\n- 완료 항목\n`;
  const snapshot = sealSnapshot({
    collectedAt: "2026-08-26T06:05:00+09:00",
    meetingDate: "2026-08-26",
    status: "sealed",
    failures: [],
    warnings: [],
    sources: {},
    autoContent: {},
    rawContent: content,
    presentationCandidates: [],
  });
  writeJsonAtomic(snapshotPath, snapshot);
  const config = {
    env: {
      snapshotPath,
      allowPartialSnapshot: false,
      outputPath: reportPath,
      outputDir: dir,
      reportDepth: 3,
      sectionHeader: header,
      aiSummarize: false,
    },
  };

  await runGenerate(config, meetingDate);

  const state = JSON.parse(fs.readFileSync(buildGenerationStatePath(reportPath), "utf8"));
  assert.strictEqual(state.schemaVersion, 1);
  assert.strictEqual(state.status, "complete");
  assert.strictEqual(state.snapshotHash, snapshot.contentHash);
  assert.strictEqual(state.reportDepth, 3);
  assert.match(
    state.attemptId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  assert.strictEqual(fs.existsSync(path.join(dir, "runs", "2026-08-26")), false);
});

test("a failed preliminary artifact write invalidates an older completed generation", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-generation-preflight-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const meetingDate = new Date("2026-08-26T00:00:00");
  const snapshotPath = path.join(dir, "snapshot.json");
  const reportPath = path.join(dir, "report.md");
  const blockedOutputDir = path.join(dir, "not-a-directory");
  fs.writeFileSync(blockedOutputDir, "block mkdir", "utf8");
  const snapshot = sealSnapshot({
    collectedAt: "2026-08-26T06:05:00+09:00",
    meetingDate: "2026-08-26",
    status: "sealed",
    failures: [],
    warnings: [],
    sources: {},
    autoContent: {},
    rawContent: "#### 조현우\n- 완료\n",
    presentationCandidates: [],
  });
  writeJsonAtomic(snapshotPath, snapshot);
  const statePath = buildGenerationStatePath(reportPath);
  writeJsonAtomic(statePath, {
    schemaVersion: 1,
    status: "complete",
    meetingDate: "2026-08-26",
    reportDepth: 3,
    snapshotHash: snapshot.contentHash,
    attemptId: "older-attempt",
  });
  const config = {
    env: {
      snapshotPath,
      allowPartialSnapshot: false,
      outputPath: reportPath,
      outputDir: blockedOutputDir,
      reportDepth: 3,
      aiSummarize: false,
    },
  };

  await assert.rejects(() => runGenerate(config, meetingDate));

  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.strictEqual(state.status, "failed");
  assert.notStrictEqual(state.attemptId, "older-attempt");
});

test("an older generate attempt cannot overwrite a newer attempt state", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-generation-owner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const statePath = path.join(dir, "report.generation.json");
  const newer = { schemaVersion: 1, status: "running", attemptId: "newer" };
  writeJsonAtomic(statePath, newer);

  assert.strictEqual(
    writeGenerationStateIfOwned(statePath, "older", { status: "complete" }),
    false
  );
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), newer);
});

test("a held generation-state lock prevents an owned state update", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-generation-owner-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const statePath = path.join(dir, "report.generation.json");
  const current = { schemaVersion: 1, status: "running", attemptId: "owner" };
  writeJsonAtomic(statePath, current);
  const held = holdFileLock(t, `${statePath}.lock`);

  assert.strictEqual(writeGenerationStateIfOwned(statePath, "owner", { status: "complete" }), false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), current);
  await held.release();
});

test("a held generation-state lock prevents generate from replacing the current attempt", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-generation-start-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const meetingDate = new Date("2026-08-26T00:00:00");
  const snapshotPath = path.join(dir, "snapshot.json");
  const reportPath = path.join(dir, "report.md");
  const snapshot = sealSnapshot({
    collectedAt: "2026-08-26T06:05:00+09:00",
    meetingDate: "2026-08-26",
    status: "sealed",
    failures: [],
    warnings: [],
    sources: {},
    autoContent: {},
    rawContent: "#### 조현우\n- 완료\n",
    presentationCandidates: [],
  });
  writeJsonAtomic(snapshotPath, snapshot);
  const statePath = buildGenerationStatePath(reportPath);
  const current = { schemaVersion: 1, status: "running", attemptId: "current-owner" };
  writeJsonAtomic(statePath, current);
  const held = holdFileLock(t, `${statePath}.lock`);
  const config = {
    env: {
      snapshotPath,
      allowPartialSnapshot: false,
      outputPath: reportPath,
      outputDir: dir,
      reportDepth: 3,
      aiSummarize: false,
    },
  };

  await assert.rejects(() => runGenerate(config, meetingDate), /locked/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), current);
  assert.strictEqual(fs.existsSync(reportPath), false);
  await held.release();
});
