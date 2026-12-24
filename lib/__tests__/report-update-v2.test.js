const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  assertPublishable,
  assertV2PublishEvidence,
  buildPublishTimeValidation,
  hasNonOverridableV2Issue,
  runUpdate,
} = require("../../index");
const { update } = require("../publisher");
const { hashObject, sha256, writeJsonAtomic } = require("../report-artifact");
const { assertRunInputs } = require("../report-run");
const {
  setupCompleteV1Run,
  setupCompleteV2Run,
} = require("./helpers/report-run-fixture");

const HEADER = '#### <span style="color:blue">조현우</span>';

function setupChangingGitEvidence(t) {
  const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-git-evidence-"));
  t.after(() => fs.rmSync(repoPath, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: repoPath, stdio: "ignore" });
  git("init");
  git("config", "user.name", "Test User");
  git("config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(repoPath, "README.md"), "baseline\n", "utf8");
  git("add", "README.md");
  git("commit", "-m", "chore: baseline");
  let resolved = false;
  return {
    repoPath,
    resolve() {
      if (resolved) return;
      resolved = true;
      fs.writeFileSync(path.join(repoPath, "config.c"), "arg.cam[i].bps = 8192;\n", "utf8");
      git("add", "config.c");
      git("commit", "-m", "fix: arg.cam[i].bps 설정 오류 수정");
    },
  };
}

test("schema v2 update blocks a changed clean report before Redmine even with override", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  fs.writeFileSync(fixture.reportPath, `${HEADER}\n- changed 77건\n`, "utf8");
  fixture.config.env.validationOverride = true;

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "clean_report_hash_mismatch"
      && /clean report hash mismatch/.test(error.message)
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 update revalidates a historically sealed PASS verdict before Redmine", async (t) => {
  const fixture = await setupCompleteV2Run(t, {
    rawContent: `${HEADER}\n- 보드검사 FAIL\n`,
    aiOutput: `${HEADER}\n- 보드검사 [[fact:T0001|FAIL]]\n`,
  });
  const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
  const promptInput = JSON.parse(fs.readFileSync(fixture.runPaths.promptInputPath, "utf8"));
  const catalog = JSON.parse(fs.readFileSync(fixture.runPaths.catalogPath, "utf8"));
  const validationPath = path.join(fixture.runPaths.runDir, runState.latestValidationPath);
  const validation = JSON.parse(fs.readFileSync(validationPath, "utf8"));
  const oldCatalogPayload = {
    schemaVersion: catalog.schemaVersion,
    facts: catalog.facts.filter((fact) => fact.type !== "test_verdict"),
  };
  const oldCatalog = {
    ...oldCatalogPayload,
    catalogHash: hashObject(oldCatalogPayload),
  };
  const annotated = fs.readFileSync(fixture.runPaths.workingDraftPath, "utf8");
  const wrongAnnotated = annotated
    .replace("보드검사", "다른명령")
    .replace(/\[\[fact:T\d{4}\|FAIL\]\]|FAIL/, "PASS");
  const wrongClean = wrongAnnotated.replace(/\[\[source:[^\]]+\]\]/g, "");
  const rawAiDraftHash = sha256(wrongAnnotated);
  const cleanReportHash = sha256(wrongClean);

  const promptInputText = JSON.stringify({
    ...promptInput,
    catalogHash: oldCatalog.catalogHash,
  }, null, 2) + "\n";
  const promptInputHash = sha256(promptInputText);
  const validationText = JSON.stringify({
    ...validation,
    status: "PASS",
    issues: [],
    catalogHash: oldCatalog.catalogHash,
    annotatedDraftHash: sha256(wrongAnnotated),
    cleanReportHash,
  }, null, 2) + "\n";
  const latestValidationHash = sha256(validationText);

  fs.writeFileSync(fixture.runPaths.catalogPath, JSON.stringify(oldCatalog, null, 2) + "\n", "utf8");
  fs.writeFileSync(fixture.runPaths.promptInputPath, promptInputText, "utf8");
  fs.writeFileSync(fixture.runPaths.aiDraftPath, wrongAnnotated, "utf8");
  fs.writeFileSync(fixture.runPaths.workingDraftPath, wrongAnnotated, "utf8");
  fs.writeFileSync(fixture.runPaths.cleanReportPath, wrongClean, "utf8");
  fs.writeFileSync(fixture.reportPath, wrongClean, "utf8");
  fs.writeFileSync(validationPath, validationText, "utf8");
  writeJsonAtomic(fixture.runPaths.statePath, {
    ...runState,
    catalogHash: oldCatalog.catalogHash,
    promptInputHash,
    rawAiDraftHash,
    cleanReportHash,
    latestValidationHash,
  });
  writeJsonAtomic(fixture.generationStatePath, {
    ...globalState,
    catalogHash: oldCatalog.catalogHash,
    promptInputHash,
    rawAiDraftHash,
    cleanReportHash,
    latestValidationHash,
  });
  fixture.config.env.validationOverride = true;

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "verdict_catalog_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 fact errors are never validation-override eligible", () => {
  const validation = {
    schemaVersion: 2,
    status: "FAIL",
    issues: [{ severity: "error", code: "fact_value_mismatch" }],
  };
  assert.strictEqual(hasNonOverridableV2Issue(validation), true);
  assert.throws(
    () => assertPublishable(validation, {
      env: { validationMode: "block", validationOverride: true },
    }),
    /cannot be overridden/
  );
});

test("schema v2 update rechecks mutable open-issue evidence before Redmine", async (t) => {
  const openLine = "- `arg.cam[i].bps` 설정 오류 (2026-05-08 기준 미해결)";
  const fixture = await setupCompleteV2Run(t, {
    rawContent: `${HEADER}\n${openLine}\n`,
    aiOutput: `${HEADER}\n- \`arg.cam[i].bps\` 설정 오류 ([[fact:V0001|2026-05-08]] 기준 미해결)\n`,
    repos: { gstApp: { path: "/fixture/gstApp" } },
    openIssueVerifierOptions: {
      runGit: () => ({ ok: true, stdout: "", error: null }),
    },
  });
  fixture.config.openIssueVerifierOptions = {
    runGit: (_repoPath, args) => args.includes("-S")
      ? { ok: true, stdout: "dc06098\tchore: 빌드 디렉토리 정리\n", error: null }
      : { ok: true, stdout: "", error: null },
  };

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    /보고서 검증 WARNING/
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 refreshes mutable git evidence after approval before Wiki mutation", async (t) => {
  const openLine = "- `arg.cam[i].bps` 설정 오류 (2026-05-08 기준 미해결)";
  let titleChecks = 0;
  const runGit = (_repoPath, args) => {
    if (!args.includes("-S")) titleChecks += 1;
    return titleChecks >= 6
      ? { ok: true, stdout: "dc06098\tfix: arg.cam[i].bps 설정 오류 수정\n", error: null }
      : { ok: true, stdout: "", error: null };
  };
  const fixture = await setupCompleteV2Run(t, {
    rawContent: `${HEADER}\n${openLine}\n`,
    aiOutput: `${HEADER}\n- \`arg.cam[i].bps\` 설정 오류 ([[fact:V0001|2026-05-08]] 기준 미해결)\n`,
    repos: { gstApp: { path: "/fixture/gstApp" } },
    openIssueVerifierOptions: { runGit },
  });

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    /보고서 검증 WARNING/
  );
  assert.ok(titleChecks >= 6);
  assert.strictEqual(fixture.redmineRequests.filter((request) => request.method === "GET").length, 1);
  assert.strictEqual(fixture.redmineRequests.filter((request) => request.method === "PUT").length, 0);
});

test("schema v1 refreshes mutable git evidence after approval before Wiki mutation", async (t) => {
  const openLine = "- `arg.cam[i].bps` 설정 오류 (2026-05-08 기준 미해결)";
  const gitEvidence = setupChangingGitEvidence(t);
  const fixture = await setupCompleteV1Run(t, {
    rawContent: `${HEADER}\n${openLine}\n`,
    repos: { gstApp: { path: gitEvidence.repoPath } },
    onRedmineRequest: (request) => {
      if (request.method === "GET") gitEvidence.resolve();
    },
  });

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    /보고서 검증 WARNING/
  );
  assert.strictEqual(fixture.redmineRequests.filter((request) => request.method === "GET").length, 1);
  assert.strictEqual(fixture.redmineRequests.filter((request) => request.method === "PUT").length, 0);
});

test("schema v1 refreshes mutable git evidence before presentation Issue creation", async (t) => {
  const originalFetch = global.fetch;
  const originalNotionKey = process.env.NOTION_API_KEY;
  t.after(() => {
    global.fetch = originalFetch;
    if (originalNotionKey === undefined) delete process.env.NOTION_API_KEY;
    else process.env.NOTION_API_KEY = originalNotionKey;
  });

  const openLine = "- `arg.cam[i].bps` 설정 오류 (2026-05-08 기준 미해결)";
  const gitEvidence = setupChangingGitEvidence(t);
  let issuePosts = 0;
  const fixture = await setupCompleteV1Run(t, {
    rawContent: `${HEADER}\n${openLine}\n`,
    reportDepth: 3,
    presentationNoteMode: "auto",
    presentationCandidates: [{
      pageId: "page-1",
      title: "발표 항목",
      notionUrl: "http://notion/page-1",
      report: "wlan",
      tagged: true,
      candidate: true,
    }],
    repos: { gstApp: { path: gitEvidence.repoPath } },
  });
  process.env.NOTION_API_KEY = "test-notion-key";
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    let body;
    if (target.includes("/projects/p.json")) {
      body = { project: { id: 7, trackers: [{ id: 8, name: "새기능" }] } };
    } else if (target.includes("/issue_statuses.json")) {
      body = { issue_statuses: [{ id: 9, name: "검토" }] };
    } else if (target.includes("/users/current.json")) {
      body = { user: { id: 10 } };
    } else if (target.includes("/issues.json") && options.method === "POST") {
      issuePosts += 1;
      body = { issue: { id: 101 } };
    } else if (target.includes("/issues.json")) {
      body = { issues: [], total_count: 0 };
    } else if (target.includes("api.notion.com/v1/blocks/")) {
      gitEvidence.resolve();
      body = { results: [], has_more: false };
    } else {
      return originalFetch(url, options);
    }
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    /보고서 검증 WARNING/
  );
  assert.strictEqual(issuePosts, 0);
});

test("schema v2 publish evidence rejects unsafe validation paths before Redmine", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const state = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  writeJsonAtomic(fixture.generationStatePath, {
    ...state,
    latestValidationPath: path.join("..", "validation.001.json"),
  });

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "validation_path_mismatch"
      && /validation path/.test(error.message)
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 publish evidence requires the latest owned validation revision", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
  fs.copyFileSync(
    path.join(fixture.runPaths.runDir, "validation.001.json"),
    path.join(fixture.runPaths.runDir, "validation.002.json")
  );
  writeJsonAtomic(fixture.generationStatePath, {
    ...globalState,
    latestValidationPath: "validation.002.json",
    validationRevision: 2,
  });
  writeJsonAtomic(fixture.runPaths.statePath, {
    ...runState,
    latestValidationPath: "validation.002.json",
    validationRevision: 2,
  });
  fixture.config.env.validationOverride = true;

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "validation_path_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 publish evidence verifies the pinned validation artifact hash", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const validationPath = path.join(fixture.runPaths.runDir, "validation.001.json");
  const validation = JSON.parse(fs.readFileSync(validationPath, "utf8"));
  fs.writeFileSync(validationPath, JSON.stringify({
    ...validation,
    checkedAt: "2099-01-01T00:00:00.000Z",
  }), "utf8");
  fixture.config.env.validationOverride = true;

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    /validation artifact hash mismatch/
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 publish evidence binds run and validation attempt ownership", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const validationPath = path.join(
    fixture.runPaths.runDir,
    "validation.001.json"
  );
  const validation = JSON.parse(fs.readFileSync(validationPath, "utf8"));
  const changedValidation = JSON.stringify({
    ...validation,
    attemptId: "22222222-2222-4222-8222-222222222222",
  }, null, 2) + "\n";
  const changedHash = sha256(changedValidation);
  fs.writeFileSync(validationPath, changedValidation, "utf8");
  const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
  const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  writeJsonAtomic(fixture.runPaths.statePath, {
    ...runState,
    latestValidationHash: changedHash,
  });
  writeJsonAtomic(fixture.generationStatePath, {
    ...globalState,
    latestValidationHash: changedHash,
  });

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "attempt_ownership_mismatch"
      && /attempt ownership mismatch/.test(error.message)
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 publish evidence binds annotated, run-clean, and canonical hashes", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const reportContent = fs.readFileSync(fixture.reportPath, "utf8");
  const state = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  fs.writeFileSync(fixture.runPaths.workingDraftPath, `${HEADER}\n- changed working\n`, "utf8");

  assert.throws(
    () => assertV2PublishEvidence({
      state,
      reportContent,
      snapshot: fixture.snapshot,
      meetingDate: fixture.meetingDate,
      config: fixture.config,
    }),
    (error) => error.code === "annotated_draft_hash_mismatch"
  );

  fs.writeFileSync(
    fixture.runPaths.workingDraftPath,
    `${HEADER}\n- 완료 항목\n`,
    "utf8"
  );
  fs.writeFileSync(fixture.runPaths.cleanReportPath, `${HEADER}\n- changed run clean\n`, "utf8");
  assert.throws(
    () => assertV2PublishEvidence({
      state,
      reportContent,
      snapshot: fixture.snapshot,
      meetingDate: fixture.meetingDate,
      config: fixture.config,
    }),
    (error) => error.code === "clean_report_hash_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 snapshot and catalog hash failures ignore override before Redmine", async (t) => {
  await t.test("snapshot", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const state = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
    writeJsonAtomic(fixture.generationStatePath, {
      ...state,
      snapshotHash: "tampered-snapshot",
    });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "snapshot_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });

  await t.test("catalog", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const catalog = JSON.parse(fs.readFileSync(fixture.runPaths.catalogPath, "utf8"));
    fs.writeFileSync(fixture.runPaths.catalogPath, JSON.stringify({
      ...catalog,
      facts: [...catalog.facts, { id: "Q9999", raw: "9999" }],
    }), "utf8");
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "catalog_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });
});

test("schema v2 coverage catalog hash failures ignore override before Redmine", async (t) => {
  await t.test("coverage catalog artifact", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const coverageCatalog = JSON.parse(
      fs.readFileSync(fixture.runPaths.coverageCatalogPath, "utf8")
    );
    fs.writeFileSync(fixture.runPaths.coverageCatalogPath, JSON.stringify({
      ...coverageCatalog,
      items: [...coverageCatalog.items, { id: "tampered-coverage-item" }],
    }), "utf8");
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "coverage_catalog_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });

  await t.test("run state", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
    writeJsonAtomic(fixture.runPaths.statePath, {
      ...runState,
      coverageCatalogHash: "tampered-run-coverage-hash",
    });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "coverage_catalog_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });

  await t.test("global generation state", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
    writeJsonAtomic(fixture.generationStatePath, {
      ...globalState,
      coverageCatalogHash: "tampered-global-coverage-hash",
    });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "coverage_catalog_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });

  await t.test("latest validation artifact", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
    const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
    const validationPath = path.join(fixture.runPaths.runDir, runState.latestValidationPath);
    const validation = JSON.parse(fs.readFileSync(validationPath, "utf8"));
    const changedValidation = JSON.stringify({
      ...validation,
      coverageCatalogHash: "tampered-validation-coverage-hash",
    }, null, 2) + "\n";
    const changedHash = sha256(changedValidation);
    fs.writeFileSync(validationPath, changedValidation, "utf8");
    writeJsonAtomic(fixture.runPaths.statePath, {
      ...runState,
      latestValidationHash: changedHash,
    });
    writeJsonAtomic(fixture.generationStatePath, {
      ...globalState,
      latestValidationHash: changedHash,
    });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "coverage_catalog_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });

  await t.test("hash-pinned prompt input metadata", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
    const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
    const promptInput = JSON.parse(fs.readFileSync(fixture.runPaths.promptInputPath, "utf8"));
    const promptInputText = JSON.stringify({
      ...promptInput,
      coverageCatalogHash: "tampered-prompt-coverage-hash",
    }, null, 2) + "\n";
    const promptInputHash = sha256(promptInputText);
    fs.writeFileSync(fixture.runPaths.promptInputPath, promptInputText, "utf8");
    writeJsonAtomic(fixture.runPaths.statePath, { ...runState, promptInputHash });
    writeJsonAtomic(fixture.generationStatePath, { ...globalState, promptInputHash });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "coverage_catalog_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });

  await t.test("coverage evidence present only in prompt input metadata", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
    const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
    const validationPath = path.join(fixture.runPaths.runDir, runState.latestValidationPath);
    const validation = JSON.parse(fs.readFileSync(validationPath, "utf8"));

    for (const owner of [globalState, runState, validation]) {
      delete owner.sourceCoverageMode;
      delete owner.coverageCatalogHash;
    }
    delete validation.sourceCoverage;
    const validationText = JSON.stringify(validation, null, 2) + "\n";
    const latestValidationHash = sha256(validationText);
    fs.writeFileSync(validationPath, validationText, "utf8");
    fs.rmSync(fixture.runPaths.coverageCatalogPath);
    writeJsonAtomic(fixture.runPaths.statePath, { ...runState, latestValidationHash });
    writeJsonAtomic(fixture.generationStatePath, { ...globalState, latestValidationHash });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      (error) => error.code === "coverage_catalog_hash_mismatch"
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });
});

test("historical schema v2 update remains compatible without coverage evidence", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const globalState = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  const runState = JSON.parse(fs.readFileSync(fixture.runPaths.statePath, "utf8"));
  const promptInput = JSON.parse(fs.readFileSync(fixture.runPaths.promptInputPath, "utf8"));
  const validationPath = path.join(fixture.runPaths.runDir, runState.latestValidationPath);
  const validation = JSON.parse(fs.readFileSync(validationPath, "utf8"));

  for (const owner of [globalState, runState, promptInput, validation]) {
    delete owner.sourceCoverageMode;
    delete owner.coverageCatalogHash;
  }
  delete validation.sourceCoverage;

  const promptInputText = JSON.stringify(promptInput, null, 2) + "\n";
  const validationText = JSON.stringify(validation, null, 2) + "\n";
  const promptInputHash = sha256(promptInputText);
  const latestValidationHash = sha256(validationText);
  fs.writeFileSync(fixture.runPaths.promptInputPath, promptInputText, "utf8");
  fs.writeFileSync(validationPath, validationText, "utf8");
  fs.rmSync(fixture.runPaths.coverageCatalogPath);
  writeJsonAtomic(fixture.runPaths.statePath, {
    ...runState,
    promptInputHash,
    latestValidationHash,
  });
  writeJsonAtomic(fixture.generationStatePath, {
    ...globalState,
    promptInputHash,
    latestValidationHash,
  });

  const catalog = JSON.parse(fs.readFileSync(fixture.runPaths.catalogPath, "utf8"));
  assert.doesNotThrow(() => assertRunInputs(
    runState,
    fixture.snapshot,
    catalog,
    {
      attemptId: fixture.attemptId,
      meetingDate: "2026-08-26",
      reportDepth: Number(fixture.config.env.reportDepth),
    }
  ));

  await runUpdate(fixture.config, fixture.meetingDate);

  assert.strictEqual(
    fixture.redmineRequests.filter((request) => request.method === "PUT").length,
    1
  );
  assert.strictEqual(fs.existsSync(fixture.runPaths.coverageCatalogPath), false);
});

test("an update the author did not approve closes no Redmine issue", async (t) => {
  const old = process.env.NOTION_API_KEY;
  process.env.NOTION_API_KEY = "fixture-only";
  t.after(() => { if (old === undefined) delete process.env.NOTION_API_KEY; else process.env.NOTION_API_KEY = old; });
  let answer;
  t.mock.method(require("node:readline"), "createInterface", () => {
    const rl = new EventEmitter();
    return Object.assign(rl, { close: () => rl.emit("close"), question: (_text, reply) => reply(answer) });
  });
  for (const [input, closed] of [["n", 0], ["y", 1]]) {
    answer = input;
    const fixture = await setupCompleteV2Run(t);
    fixture.config.env.autoApprove = false;
    fixture.config.env.presentationNoteMode = "tagged";
    let calls = 0;
    await runUpdate(fixture.config, fixture.meetingDate, {
      queryCompletedNotes: async () => [], closePresentedNotes: async () => { calls += 1; return []; },
    });
    assert.equal(fixture.redmineRequests.filter((request) => request.method === "PUT").length, closed, input);
    assert.equal(calls, closed, input);
  }
});

test("schema v2 annotated hash failure ignores override before Redmine", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  fs.writeFileSync(fixture.runPaths.workingDraftPath, `${HEADER}\n- changed working\n`, "utf8");
  fixture.config.env.validationOverride = true;

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "annotated_draft_hash_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 prompt-input hash failure is non-overridable before Redmine", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  fs.appendFileSync(fixture.runPaths.promptInputPath, "tampered\n", "utf8");
  fixture.config.env.validationOverride = true;

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "prompt_input_hash_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 raw AI draft hash failure is non-overridable before Redmine", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  fs.appendFileSync(fixture.runPaths.aiDraftPath, "tampered\n", "utf8");
  fixture.config.env.validationOverride = true;

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    (error) => error.code === "raw_ai_draft_hash_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 update publishes the same hash-pinned report string", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const reportContent = fs.readFileSync(fixture.reportPath, "utf8");
  fixture.config.env.aiProvider = "codex";

  const result = await runUpdate(fixture.config, fixture.meetingDate);

  const puts = fixture.redmineRequests.filter((request) => request.method === "PUT");
  const gets = fixture.redmineRequests.filter((request) => request.method === "GET");
  assert.strictEqual(puts.length, 1);
  assert.strictEqual(gets.length, 3);
  assert.ok(JSON.parse(puts[0].body).wiki_page.text.includes(reportContent.trimEnd()));
  assert.match(result.publication.finalSection, /\*작성: Claude Code \d{4}-\d{2}-\d{2}/);
});

test("a review block is placed after notes and before the footer and is excluded from content validation", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const reportContent = fs.readFileSync(fixture.reportPath, "utf8");
  const block = "**검토 필요(자동)**\n- 3: open_status_without_as_of\n  - `블록 전용 발췌 미해결`";
  const checked = [];

  const publication = await update(fixture.config, fixture.meetingDate, {
    draftContent: reportContent,
    reviewBlock: block,
    loadNoteRefs: async () => [{ id: 101, title: "발표 항목" }],
    assertReady: (content) => { if (typeof content === "string") checked.push(content); },
  });

  const section = publication.finalSection;
  const notes = section.indexOf("**발표노트(상세)**\n- 발표 항목 — #101");
  assert.ok(notes > 0, section);
  assert.ok(section.indexOf(`\n\n${block}\n\n*작성: `) > notes, section);
  assert.match(section, /\n\n\*작성: [^\n]*\*\n\n---$/);
  const put = JSON.parse(fixture.redmineRequests.find((request) => request.method === "PUT").body);
  assert.ok(put.wiki_page.text.includes(block));
  assert.ok(checked.length > 0);
  for (const content of checked) {
    assert.ok(!content.includes("검토 필요(자동)") && !content.includes("블록 전용 발췌"), content);
    assert.ok(content.includes("**발표노트(상세)**") && /\*작성: /.test(content));
  }
});

test("schema v2 update attributes the published footer to its sealed Codex generation", async (t) => {
  const fixture = await setupCompleteV2Run(t, { aiProvider: "codex" });
  fixture.config.env.aiProvider = "claude";

  const result = await runUpdate(fixture.config, fixture.meetingDate);

  assert.match(result.publication.finalSection, /\*작성: Codex \d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(result.publication.finalSection, /작성: Claude Code/);
});

test("schema v2 deterministic fallback footer does not credit the failed provider", async (t) => {
  const fixture = await setupCompleteV2Run(t, {
    aiProvider: "codex",
    aiGenerationMethod: "source_selection",
    sourceSelectionFallback: true,
    reportDepth: 3,
    aiOutput: '{"invalid":"selection"}',
    rawContent: [
      HEADER,
      "- PIM",
      "  - Application",
      "    - 720p 모드에서만",
      "      - FPS 상한 30에서 60으로 변경",
      "",
    ].join("\n"),
    categories: {
      app: { parent: "PIM", label: "Application", templateKey: "APP" },
    },
    autoContent: { "{{APP}}": "- updated" },
  });
  const selection = JSON.parse(
    fs.readFileSync(path.join(fixture.runPaths.runDir, "source-selection.json"), "utf8")
  );
  assert.strictEqual(selection.origin, "deterministic_fallback");

  const result = await runUpdate(fixture.config, fixture.meetingDate);

  assert.match(result.publication.finalSection, /\*작성: 자동 생성 \d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(result.publication.finalSection, /작성: (?:Codex|Claude Code)/);
});

test("schema v2 blocks an undated open status in a presentation title before Issue creation", async (t) => {
  const originalNotionKey = process.env.NOTION_API_KEY;
  t.after(() => {
    if (originalNotionKey === undefined) delete process.env.NOTION_API_KEY;
    else process.env.NOTION_API_KEY = originalNotionKey;
  });
  process.env.NOTION_API_KEY = "test-notion-key";

  const fixture = await setupCompleteV2Run(t, {
    reportDepth: 3,
    presentationNoteMode: "auto",
    presentationCandidates: [{
      pageId: "page-undated-todo",
      title: "TODO 발표 정리",
      notionUrl: "http://notion/page-undated-todo",
      report: "wlan",
      tagged: true,
      candidate: true,
    }],
  });

  await assert.rejects(
    () => runUpdate(fixture.config, fixture.meetingDate),
    /보고서 검증 FAIL/
  );
  assert.strictEqual(
    fixture.redmineRequests.filter((request) => request.method === "PUT").length,
    0
  );
});

test("schema v2 normalizes astral characters before validation, hashing, and publish", async (t) => {
  const reportWithAstral = `${HEADER}\n- 완료 😀 항목\n`;
  const fixture = await setupCompleteV2Run(t, {
    rawContent: reportWithAstral,
    aiOutput: reportWithAstral,
  });
  const canonical = fs.readFileSync(fixture.reportPath, "utf8");

  assert.doesNotMatch(canonical, /😀/u);
  const result = await runUpdate(fixture.config, fixture.meetingDate);
  const published = fs.readFileSync(result.publishedPath, "utf8");
  const puts = fixture.redmineRequests.filter((request) => request.method === "PUT");
  const payloadText = JSON.parse(puts[0].body).wiki_page.text;

  assert.doesNotMatch(published, /😀/u);
  assert.doesNotMatch(payloadText, /😀/u);
  assert.ok(published.startsWith(canonical.trimEnd()));
  assert.ok(payloadText.includes(published.trimEnd()));
});

test("schema v2 assertReady blocks every Wiki request after canonical mutation", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const state = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  const reportContent = fs.readFileSync(fixture.reportPath, "utf8");
  fs.writeFileSync(fixture.reportPath, `${HEADER}\n- raced canonical edit\n`, "utf8");

  await assert.rejects(
    () => update(fixture.config, fixture.meetingDate, {
      draftContent: reportContent,
      assertReady: () => assertV2PublishEvidence({
        state,
        reportContent,
        snapshot: fixture.snapshot,
        meetingDate: fixture.meetingDate,
        config: fixture.config,
      }),
    }),
    (error) => error.code === "clean_report_hash_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v2 assertReady blocks every Wiki request after snapshot mutation", async (t) => {
  const fixture = await setupCompleteV2Run(t);
  const state = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
  const reportContent = fs.readFileSync(fixture.reportPath, "utf8");
  writeJsonAtomic(fixture.generationStatePath, {
    ...state,
    snapshotHash: "raced-snapshot",
  });

  await assert.rejects(
    () => update(fixture.config, fixture.meetingDate, {
      draftContent: reportContent,
      assertReady: () => assertV2PublishEvidence({
        state,
        reportContent,
        snapshot: fixture.snapshot,
        meetingDate: fixture.meetingDate,
        config: fixture.config,
      }),
    }),
    (error) => error.code === "snapshot_hash_mismatch"
  );
  assert.strictEqual(fixture.redmineRequests.length, 0);
});

test("schema v1 update remains compatible with direct report edits", async (t) => {
  const fixture = await setupCompleteV1Run(t);
  const edited = `${HEADER}\n- 사람이 직접 편집한 완료 항목\n`;
  fs.writeFileSync(fixture.reportPath, edited, "utf8");

  await runUpdate(fixture.config, fixture.meetingDate);

  const puts = fixture.redmineRequests.filter((request) => request.method === "PUT");
  assert.strictEqual(puts.length, 1);
  assert.ok(JSON.parse(puts[0].body).wiki_page.text.includes(edited.trimEnd()));
});

test("schema v2 generation state cannot be downgraded to schema v1", async (t) => {
  await t.test("v2 ownership fields remain", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const state = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
    writeJsonAtomic(fixture.generationStatePath, { ...state, schemaVersion: 1 });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      /schema v2 downgrade/
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });

  await t.test("v2 ownership fields are deleted", async (t) => {
    const fixture = await setupCompleteV2Run(t);
    const state = JSON.parse(fs.readFileSync(fixture.generationStatePath, "utf8"));
    writeJsonAtomic(fixture.generationStatePath, {
      schemaVersion: 1,
      status: state.status,
      meetingDate: state.meetingDate,
      reportDepth: state.reportDepth,
      snapshotHash: state.snapshotHash,
      attemptId: state.attemptId,
    });
    fixture.config.env.validationOverride = true;

    await assert.rejects(
      () => runUpdate(fixture.config, fixture.meetingDate),
      /schema v2 downgrade/
    );
    assert.strictEqual(fixture.redmineRequests.length, 0);
  });
});

test("publish-time validation preserves immutable evidence and replaces mutable issues", () => {
  const evidence = {
    schemaVersion: 2,
    status: "PASS",
    attemptId: "11111111-1111-4111-8111-111111111111",
    snapshotHash: "snapshot-hash",
    catalogHash: "catalog-hash",
    annotatedDraftHash: "annotated-hash",
    cleanReportHash: "clean-hash",
    checkedAt: "2026-08-26T00:00:00.000Z",
    facts: { openIssueChecks: [{ kind: "old" }] },
    issues: [{ severity: "error", code: "fact_value_mismatch" }],
  };
  const publishTime = {
    issues: [{ severity: "warning", code: "open_status_resolution_evidence" }],
    openIssueChecks: [{ kind: "fresh" }],
  };

  const actual = buildPublishTimeValidation(evidence, publishTime);

  assert.strictEqual(actual.schemaVersion, 2);
  assert.strictEqual(actual.status, "WARNING");
  assert.strictEqual(actual.attemptId, "11111111-1111-4111-8111-111111111111");
  assert.strictEqual(actual.snapshotHash, "snapshot-hash");
  assert.strictEqual(actual.catalogHash, "catalog-hash");
  assert.strictEqual(actual.annotatedDraftHash, "annotated-hash");
  assert.strictEqual(actual.cleanReportHash, "clean-hash");
  assert.deepStrictEqual(actual.issues, publishTime.issues);
  assert.deepStrictEqual(actual.facts.openIssueChecks, publishTime.openIssueChecks);
  assert.notStrictEqual(actual.checkedAt, "2026-08-26T00:00:00.000Z");
});
