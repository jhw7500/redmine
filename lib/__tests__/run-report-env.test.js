const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sealSnapshot, writeJsonAtomic } = require("../report-artifact");

const projectRoot = path.resolve(__dirname, "../..");
const runtimeFixtureEntries = [
  "index.js",
  "repo-config.json",
  "translation-rules.json",
  "lib",
  "scripts",
  "templates",
  "run-report-env.sh",
  "run-generate-env.sh",
  "run-update-env.sh",
  "run-weekly-prepare-env.sh",
  "run-weekly-publish-env.sh",
  "run-weekly-pair-env.sh",
];

function writeExecutable(filePath, content) {
  fs.writeFileSync(filePath, content, "utf8");
  fs.chmodSync(filePath, 0o755);
}

function writeNodeExecutable(filePath, content) {
  writeExecutable(filePath, `#!${process.execPath}\n${content}`);
}

function writeFixtureEnv(root, content) {
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
  const stats = fs.lstatSync(envPath);
  assert.strictEqual(stats.isFile(), true);
  assert.strictEqual(stats.isSymbolicLink(), false);
  return envPath;
}

function copyRuntimeFixture(t, sourceRoot = projectRoot) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-weekly-wrapper-"));
  const root = path.join(dir, "checkout");
  fs.mkdirSync(root);
  for (const entry of runtimeFixtureEntries) {
    const source = path.join(sourceRoot, entry);
    if (!fs.existsSync(source)) continue;
    fs.cpSync(source, path.join(root, entry), {
      recursive: true,
      filter(candidate) {
        const stats = fs.lstatSync(candidate);
        return stats.isDirectory() || stats.isFile();
      },
    });
  }
  const binDir = path.join(dir, "bin");
  const homeDir = path.join(dir, "home");
  fs.mkdirSync(binDir);
  fs.mkdirSync(homeDir);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, root, binDir, homeDir };
}

test("runtime fixture excludes source env files and symlinks before creating its own .env", (t) => {
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-unsafe-source-"));
  const externalSecret = path.join(sourceRoot, "..", `${path.basename(sourceRoot)}-secret`);
  fs.writeFileSync(externalSecret, "SOURCE_SECRET=do-not-copy\n");
  fs.writeFileSync(path.join(sourceRoot, "repo-config.json"), "fixture-runtime-file\n");
  fs.writeFileSync(path.join(sourceRoot, ".env.local"), "LOCAL_SECRET=do-not-copy\n");
  fs.symlinkSync(externalSecret, path.join(sourceRoot, ".env"));
  fs.symlinkSync(externalSecret, path.join(sourceRoot, "index.js"));
  fs.mkdirSync(path.join(sourceRoot, "lib"));
  fs.symlinkSync(externalSecret, path.join(sourceRoot, "lib", "linked-secret.js"));
  t.after(() => {
    fs.rmSync(sourceRoot, { recursive: true, force: true });
    fs.rmSync(externalSecret, { force: true });
  });

  const fixture = copyRuntimeFixture(t, sourceRoot);
  assert.strictEqual(fs.readFileSync(path.join(fixture.root, "repo-config.json"), "utf8"),
    "fixture-runtime-file\n");
  assert.strictEqual(fs.existsSync(path.join(fixture.root, ".env")), false);
  assert.strictEqual(fs.existsSync(path.join(fixture.root, ".env.local")), false);
  assert.strictEqual(fs.existsSync(path.join(fixture.root, "index.js")), false);
  assert.strictEqual(fs.existsSync(path.join(fixture.root, "lib", "linked-secret.js")), false);

  const fixtureEnv = writeFixtureEnv(fixture.root, "FIXTURE_ONLY=1\n");
  assert.strictEqual(fs.lstatSync(fixtureEnv).isFile(), true);
  assert.strictEqual(fs.lstatSync(fixtureEnv).isSymbolicLink(), false);
  assert.strictEqual(fs.readFileSync(externalSecret, "utf8"), "SOURCE_SECRET=do-not-copy\n");
});

function isolatedEnv(fixture, overrides = {}) {
  return {
    ...process.env,
    HOME: fixture.homeDir,
    BASH_ENV: "",
    ENV: "",
    PATH: `${fixture.binDir}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    NOTION_API_KEY: "",
    REDMINE_API_KEY: "",
    TELEGRAM_BOT_TOKEN: "",
    TELEGRAM_CHAT_ID: "",
    SLACK_BOT_TOKEN: "",
    SLACK_CHANNEL_ID: "",
    SLACK_BRIEFING_CHANNEL_ID: "",
    SLACK_BRIEFING_TEAM_ID: "",
    SLACK_BRIEFING_BOT_ID: "",
    SLACK_BRIEFING_BOT_USER_ID: "",
    SLACK_BRIEFING_PEER_USER_ID: "",
    ...overrides,
  };
}

test("isolated wrapper PATH keeps the running Node binary available", (t) => {
  const fixture = copyRuntimeFixture(t);
  const pathEntries = isolatedEnv(fixture).PATH.split(path.delimiter);
  assert.ok(pathEntries.includes(path.dirname(process.execPath)));
});

test('pair wrapper preserves explicit depth selection over dotenv and defaults to depth2', t => {
  const fixture = copyRuntimeFixture(t);
  const capturePath = path.join(fixture.dir, 'pair-capture.json');
  writeNodeExecutable(path.join(fixture.binDir, 'bash'), `
    const args = process.argv.slice(2);
    if (args.length === 1 && require('node:path').basename(args[0]) === 'run-report-env.sh') {
      const result = require('node:child_process').spawnSync('/usr/bin/bash', args, {env:process.env,stdio:'inherit'});
      process.exit(result.status === null ? 1 : result.status);
    }
    require('node:fs').writeFileSync(process.env.CAPTURE_PATH, JSON.stringify({
      mode:process.env.MODE,depth:process.env.WEEKLY_PUBLISH_DEPTH,profileDepth:process.env.REPORT_DEPTH,
      date:process.env.MEETING_DATE,output:process.env.OUTPUT_DIR,
      quotaFallbackProvider:process.env.AI_QUOTA_FALLBACK_PROVIDER || '',
      quotaFallbackModel:process.env.AI_QUOTA_FALLBACK_MODEL || '',
      briefingRecipient:process.env.SLACK_BRIEFING_CHANNEL_ID || '',
      botFromRepowire:process.env.SLACK_BOT_TOKEN === 'xoxb-fixture-repowire',
    }));
  `);
  writeFixtureEnv(fixture.root, 'MODE=wrong\nWEEKLY_PUBLISH_DEPTH=3\nMEETING_DATE=2000-01-01\nOUTPUT_DIR=wrong\n');
  fs.mkdirSync(path.join(fixture.homeDir, '.repowire'));
  fs.writeFileSync(path.join(fixture.homeDir, '.repowire/config.yaml'),
    'slack:\n  bot_token: xoxb-fixture-repowire\n  channel_id: CSHARED\n');
  for (const args of [['publish'], ['publish','3'], ['publish','auto'], ['prepare'], ['preview'], ['send']]) {
    const result = spawnSync('/usr/bin/bash', [path.join(fixture.root,'run-weekly-pair-env.sh'), ...args], {
      encoding:'utf8', env:isolatedEnv(fixture,{CAPTURE_PATH:capturePath,MEETING_DATE:'2026-09-09',OUTPUT_DIR:fixture.dir}),
    });
    assert.equal(result.status, 0, result.stderr);
    const capture = JSON.parse(fs.readFileSync(capturePath));
    assert.equal(capture.mode, 'weekly-pair-' + args[0]);
    assert.equal(capture.depth, args[1] || '2');
    assert.equal(capture.profileDepth, '2');
    assert.equal(capture.date, '2026-09-09');
    assert.equal(capture.output, fixture.dir);
    assert.equal(capture.quotaFallbackProvider, args[0] === 'prepare' && args.length === 1 ? 'claude' : '');
    assert.equal(capture.quotaFallbackModel, args[0] === 'prepare' && args.length === 1 ? 'opus' : '');
    assert.equal(capture.briefingRecipient, '');
    if (args[0] === 'send') assert.equal(capture.botFromRepowire, true);
  }
  const bad = spawnSync('/usr/bin/bash', [path.join(fixture.root,'run-weekly-pair-env.sh'),'publish','4'], {
    encoding:'utf8',env:isolatedEnv(fixture),
  });
  assert.equal(bad.status, 64);
  const emptyProvider=spawnSync('/usr/bin/bash',[path.join(fixture.root,'run-weekly-pair-env.sh'),'prepare',''],{
    encoding:'utf8',env:isolatedEnv(fixture),
  });
  assert.equal(emptyProvider.status,64);
});

test('pair wrapper enables quota retry only for the default provider', t => {
  const fixture = copyRuntimeFixture(t);
  const capturePath = path.join(fixture.dir, 'quota-policy.json');
  writeNodeExecutable(path.join(fixture.binDir, 'bash'), `
    const args = process.argv.slice(2);
    if (args.length === 1 && require('node:path').basename(args[0]) === 'run-report-env.sh') {
      const result = require('node:child_process').spawnSync('/usr/bin/bash', args, {env:process.env,stdio:'inherit'});
      process.exit(result.status === null ? 1 : result.status);
    }
    require('node:fs').writeFileSync(process.env.CAPTURE_PATH, JSON.stringify({
      provider:process.env.AI_PROVIDER,model:process.env.AI_MODEL,
      fallbackProvider:process.env.AI_QUOTA_FALLBACK_PROVIDER || null,
      fallbackModel:process.env.AI_QUOTA_FALLBACK_MODEL || null,
    }));
  `);
  for (const [args, expected] of [
    [['prepare'], {provider:'codex',model:'gpt-6.2-sol',fallbackProvider:'claude',fallbackModel:'opus'}],
    [['prepare','codex'], {provider:'codex',model:'gpt-6.2-sol',fallbackProvider:null,fallbackModel:null}],
    [['prepare','claude'], {provider:'claude',model:'opus',fallbackProvider:null,fallbackModel:null}],
  ]) {
    const result=spawnSync('/usr/bin/bash',[path.join(fixture.root,'run-weekly-pair-env.sh'),...args],{
      encoding:'utf8',env:isolatedEnv(fixture,{CAPTURE_PATH:capturePath,
        AI_QUOTA_FALLBACK_PROVIDER:'codex',AI_QUOTA_FALLBACK_MODEL:'hostile'}),
    });
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(capturePath,'utf8')),expected);
  }
});

test("environment wrappers execute the index from their own checkout", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-env-wrapper-"));
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir);
  const fakeBash = path.join(binDir, "bash");
  fs.writeFileSync(fakeBash, `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.CAPTURE_PATH, JSON.stringify({
  args: process.argv.slice(2),
  mode: process.env.MODE,
}));
`, "utf8");
  fs.chmodSync(fakeBash, 0o755);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const reportArgs = [
    path.join(projectRoot, "scripts/run-with-lock.sh"),
    path.join(projectRoot, "out/report-run.lock"),
    "node",
    path.join(projectRoot, "index.js"),
  ];
  const cases = [
    {
      wrapper: "run-report-env.sh",
      inputMode: "prune",
      expectedMode: "prune",
      expectedArgs: reportArgs,
    },
    {
      wrapper: "run-generate-env.sh",
      inputMode: null,
      expectedMode: "generate",
      expectedArgs: [path.join(projectRoot, "run-report-env.sh")],
    },
    {
      wrapper: "run-update-env.sh",
      inputMode: "generate",
      expectedMode: "update",
      expectedArgs: [path.join(projectRoot, "run-report-env.sh")],
    },
  ];

  for (const { wrapper, inputMode, expectedMode, expectedArgs } of cases) {
    const capturePath = path.join(dir, `${wrapper}.json`);
    const env = {
      ...process.env,
      CAPTURE_PATH: capturePath,
      NOTION_API_KEY: "test-key",
      PATH: `${binDir}:${process.env.PATH}`,
    };
    if (inputMode === null) delete env.MODE;
    else env.MODE = inputMode;

    const result = spawnSync("/usr/bin/bash", [path.join(projectRoot, wrapper)], {
      encoding: "utf8",
      env,
    });

    assert.strictEqual(result.status, 0, `${wrapper}: ${result.stderr}`);
    const captured = JSON.parse(fs.readFileSync(capturePath, "utf8"));
    assert.deepStrictEqual(captured, {
      args: expectedArgs,
      mode: expectedMode,
    });
  }
});

test("CLI wrappers keep unavailable commit-body repositories inside the snapshot contract", (t) => {
  const fixture = copyRuntimeFixture(t);
  const preloadPath = path.join(fixture.dir, "hide-git-checkouts.cjs");
  fs.writeFileSync(preloadPath, [
    'const fs = require("node:fs");',
    "const originalExistsSync = fs.existsSync;",
    "fs.existsSync = function existsSync(candidate) {",
    '  if (String(candidate).endsWith("/.git")) return false;',
    "  return originalExistsSync.call(this, candidate);",
    "};",
    "",
  ].join("\n"), "utf8");

  const configPath = path.join(fixture.root, "repo-config.json");
  const repoConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
  repoConfig.sources.notion.enabled = false;
  repoConfig.sources.session.enabled = false;
  fs.writeFileSync(configPath, JSON.stringify(repoConfig, null, 2) + "\n", "utf8");

  const outputDir = path.join(fixture.dir, "output");
  const snapshotPath = path.join(outputDir, "legacy.snapshot.json");
  const reportPath = path.join(outputDir, "report.md");
  fs.mkdirSync(outputDir);
  const legacyEvidence = "legacy-unscanned-evidence";
  const writeLegacySnapshot = () => writeJsonAtomic(snapshotPath, sealSnapshot({
    collectedAt: "2026-09-30T06:00:00.000Z",
    meetingDate: "2026-09-30",
    status: "sealed",
    failures: [],
    warnings: [],
    sources: {},
    autoContent: { "{{ETC_KO}}": `  - ${legacyEvidence}` },
    rawContent: `#### Fixture\n- ${legacyEvidence}\n`,
    presentationCandidates: [],
  }));
  const enabledTargets = Object.entries(repoConfig.repos)
    .filter(([, repo]) => repo.includeCommitBody === true)
    .map(([name]) => name)
    .sort();
  const baseEnv = isolatedEnv(fixture, {
    NODE_OPTIONS: `--require ${preloadPath}`,
    MEETING_DATE: "2026-09-30",
    OUTPUT_DIR: outputDir,
    OUTPUT_PATH: reportPath,
    SNAPSHOT_PATH: snapshotPath,
    PRESENTATION_NOTE_MODE: "off",
    AI_SUMMARIZE: "0",
    ALLOW_PARTIAL_SNAPSHOT: "1",
    REDMINE_API_KEY: "fixture-redmine-key",
  });

  writeLegacySnapshot();
  const collected = spawnSync(
    "/usr/bin/bash",
    [path.join(fixture.root, "run-report-env.sh")],
    { encoding: "utf8", env: { ...baseEnv, MODE: "collect" } }
  );
  assert.strictEqual(collected.status, 0, collected.stderr);
  const recollected = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
  assert.strictEqual(JSON.stringify(recollected).includes(legacyEvidence), false);
  assert.deepStrictEqual(
    recollected.securityContracts.commitBodyRepositories,
    enabledTargets
  );

  for (const wrapper of ["run-generate-env.sh", "run-update-env.sh"]) {
    writeLegacySnapshot();
    fs.rmSync(reportPath, { force: true });
    const result = spawnSync(
      "/usr/bin/bash",
      [path.join(fixture.root, wrapper)],
      {
        encoding: "utf8",
        env: {
          ...baseEnv,
          MODE: wrapper === "run-update-env.sh" ? "update" : "generate",
        },
      }
    );
    assert.strictEqual(result.status, 1, `${wrapper}: ${result.stderr}`);
    assert.match(result.stderr, /Snapshot does not match the current commit-body credential scan contract/);
    assert.strictEqual(fs.existsSync(reportPath), false);
  }
});

test("weekly wrappers apply fixed profiles after .env and preserve caller recovery values", (t) => {
  const fixture = copyRuntimeFixture(t);
  const capturePath = path.join(fixture.dir, "capture.json");
  const entryCapturePath = path.join(fixture.dir, "entry.txt");
  writeNodeExecutable(path.join(fixture.binDir, "bash"), `
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.length === 1 && path.basename(args[0]) === "run-report-env.sh") {
  fs.writeFileSync(process.env.ENTRY_CAPTURE_PATH, args[0]);
  const result = spawnSync("/usr/bin/bash", args, { env: process.env, stdio: "inherit" });
  process.exit(result.status === null ? 1 : result.status);
}
fs.writeFileSync(process.env.CAPTURE_PATH, JSON.stringify({
  args,
  mode: process.env.MODE,
  aiSummarize: process.env.AI_SUMMARIZE,
  aiProvider: process.env.AI_PROVIDER,
  aiModel: process.env.AI_MODEL,
  aiEffort: process.env.AI_EFFORT,
  aiGenerationMethod: process.env.AI_GENERATION_METHOD,
  aiGenerationScope: process.env.AI_GENERATION_SCOPE,
  sourceSelectionFallback: process.env.SOURCE_SELECTION_FALLBACK,
  autoApprove: process.env.AUTO_APPROVE,
  reportDepth: process.env.REPORT_DEPTH,
  validationMode: process.env.VALIDATION_MODE,
  validationOverride: process.env.VALIDATION_OVERRIDE,
  presentationNoteMode: process.env.PRESENTATION_NOTE_MODE,
  meetingDate: process.env.MEETING_DATE,
  outputDir: process.env.OUTPUT_DIR,
  snapshotPath: process.env.SNAPSHOT_PATH,
}));
`);
  writeFixtureEnv(fixture.root, [
    "MODE=from-dotenv",
    "REDMINE_WEEKLY_PROFILE=unknown-from-dotenv",
    "AI_SUMMARIZE=0",
    "AI_PROVIDER=claude",
    "AI_MODEL=hostile-model",
    "AI_EFFORT=max",
    "AI_GENERATION_METHOD=freeform",
    "AI_GENERATION_SCOPE=project",
    "SOURCE_SELECTION_FALLBACK=0",
    "AUTO_APPROVE=0",
    "REPORT_DEPTH=1",
    "VALIDATION_MODE=warn",
    "VALIDATION_OVERRIDE=1",
    "PRESENTATION_NOTE_MODE=off",
    "MEETING_DATE=1999-01-01",
    "OUTPUT_DIR=/dotenv/output",
    "SNAPSHOT_PATH=/dotenv/snapshot.json",
  ].join("\n"));

  const recovery = {
    MEETING_DATE: "2026-09-16",
    OUTPUT_DIR: path.join(fixture.dir, "recovery-output"),
    SNAPSHOT_PATH: path.join(fixture.dir, "recovery-snapshot.json"),
  };
  const common = {
    reportDepth: "2",
    validationMode: "block",
    validationOverride: "0",
    presentationNoteMode: "suggest",
    meetingDate: recovery.MEETING_DATE,
    outputDir: recovery.OUTPUT_DIR,
    snapshotPath: recovery.SNAPSHOT_PATH,
  };
  const cases = [
    {
      wrapper: "run-weekly-prepare-env.sh",
      expected: {
        mode: "weekly-prepare",
        aiSummarize: "1",
        aiProvider: "codex",
        aiModel: "gpt-6.2-sol",
        aiEffort: "low",
        aiGenerationMethod: "source_selection",
        aiGenerationScope: "whole",
        sourceSelectionFallback: "1",
        autoApprove: "0",
        ...common,
      },
    },
    {
      wrapper: "run-weekly-publish-env.sh",
      expected: {
        mode: "weekly-publish",
        aiSummarize: "0",
        aiProvider: "claude",
        aiModel: "hostile-model",
        aiEffort: "max",
        aiGenerationMethod: "freeform",
        aiGenerationScope: "project",
        sourceSelectionFallback: "0",
        autoApprove: "1",
        ...common,
      },
    },
  ];

  for (const { wrapper, expected } of cases) {
    fs.rmSync(capturePath, { force: true });
    fs.rmSync(entryCapturePath, { force: true });
    const result = spawnSync("/usr/bin/bash", [path.join(fixture.root, wrapper)], {
      encoding: "utf8",
      env: isolatedEnv(fixture, {
        ...recovery,
        CAPTURE_PATH: capturePath,
        ENTRY_CAPTURE_PATH: entryCapturePath,
        MODE: "hostile-inherited-mode",
        REDMINE_WEEKLY_PROFILE: "hostile-inherited-profile",
        AI_SUMMARIZE: "0",
        AI_PROVIDER: "claude",
        AI_MODEL: "hostile-inherited-model",
        AI_EFFORT: "max",
        AI_GENERATION_METHOD: "freeform",
        AI_GENERATION_SCOPE: "project",
        SOURCE_SELECTION_FALLBACK: "0",
        AUTO_APPROVE: "0",
        REPORT_DEPTH: "1",
        VALIDATION_MODE: "warn",
        VALIDATION_OVERRIDE: "1",
        PRESENTATION_NOTE_MODE: "off",
      }),
    });

    assert.strictEqual(result.status, 0, `${wrapper}: ${result.stderr}`);
    assert.strictEqual(fs.readFileSync(entryCapturePath, "utf8"),
      path.join(fixture.root, "run-report-env.sh"));
    const captured = JSON.parse(fs.readFileSync(capturePath, "utf8"));
    assert.deepStrictEqual(captured, {
      args: [
        path.join(fixture.root, "scripts/run-with-lock.sh"),
        path.join(fixture.root, "out/report-run.lock"),
        "node",
        path.join(fixture.root, "index.js"),
      ],
      ...expected,
    });
  }
});

test("weekly recovery settings distinguish explicit empty, .env defaults, and unset", async (t) => {
  const cases = [
    {
      name: "explicit empty survives dotenv",
      dotenv: "MEETING_DATE=2026-01-01\nOUTPUT_DIR=/dotenv/out\nSNAPSHOT_PATH=/dotenv/snapshot.json\n",
      recovery: { MEETING_DATE: "", OUTPUT_DIR: "", SNAPSHOT_PATH: "" },
      expected: {
        MEETING_DATE: { isSet: true, value: "" },
        OUTPUT_DIR: { isSet: true, value: "" },
        SNAPSHOT_PATH: { isSet: true, value: "" },
      },
    },
    {
      name: "caller unset uses dotenv defaults",
      dotenv: "MEETING_DATE=2026-01-01\nOUTPUT_DIR=/dotenv/out\nSNAPSHOT_PATH=/dotenv/snapshot.json\n",
      recovery: {},
      expected: {
        MEETING_DATE: { isSet: true, value: "2026-01-01" },
        OUTPUT_DIR: { isSet: true, value: "/dotenv/out" },
        SNAPSHOT_PATH: { isSet: true, value: "/dotenv/snapshot.json" },
      },
    },
    {
      name: "caller and dotenv unset stay unset",
      dotenv: "AI_SUMMARIZE=0\n",
      recovery: {},
      expected: {
        MEETING_DATE: { isSet: false, value: null },
        OUTPUT_DIR: { isSet: false, value: null },
        SNAPSHOT_PATH: { isSet: false, value: null },
      },
    },
  ];

  for (const settings of cases) await t.test(settings.name, (t) => {
    const fixture = copyRuntimeFixture(t);
    const capturePath = path.join(fixture.dir, "recovery.json");
    writeFixtureEnv(fixture.root, settings.dotenv);
    writeNodeExecutable(path.join(fixture.binDir, "bash"), `
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.length === 1 && path.basename(args[0]) === "run-report-env.sh") {
  const result = spawnSync("/usr/bin/bash", args, { env: process.env, stdio: "inherit" });
  process.exit(result.status === null ? 1 : result.status);
}
const recovery = {};
for (const key of ["MEETING_DATE", "OUTPUT_DIR", "SNAPSHOT_PATH"]) {
  recovery[key] = {
    isSet: Object.prototype.hasOwnProperty.call(process.env, key),
    value: process.env[key] ?? null,
  };
}
fs.writeFileSync(process.env.CAPTURE_PATH, JSON.stringify(recovery));
`);
    const env = isolatedEnv(fixture, { CAPTURE_PATH: capturePath, ...settings.recovery });
    for (const key of ["MEETING_DATE", "OUTPUT_DIR", "SNAPSHOT_PATH"]) {
      if (!Object.prototype.hasOwnProperty.call(settings.recovery, key)) delete env[key];
    }
    const result = spawnSync("/usr/bin/bash", [
      path.join(fixture.root, "run-weekly-prepare-env.sh"),
    ], { encoding: "utf8", env });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(capturePath, "utf8")), settings.expected);
  });
});

test("run-report-env rejects an unknown private weekly profile before report execution", (t) => {
  const fixture = copyRuntimeFixture(t);
  const executionPath = path.join(fixture.dir, "report-executed");
  writeNodeExecutable(path.join(fixture.binDir, "bash"), `
require("node:fs").writeFileSync(process.env.REPORT_EXECUTION_PATH, "executed");
`);
  const result = spawnSync("/usr/bin/bash", [path.join(fixture.root, "run-report-env.sh")], {
    encoding: "utf8",
    env: isolatedEnv(fixture, {
      NOTION_API_KEY: "fixture-key",
      REDMINE_WEEKLY_PROFILE: "mystery",
      REPORT_EXECUTION_PATH: executionPath,
    }),
  });
  assert.strictEqual(result.status, 64, result.stderr);
  assert.match(result.stderr, /unknown weekly profile/i);
  assert.strictEqual(fs.existsSync(executionPath), false);
});

test("weekly wrapper failures alert once and terminal publish skips without another alert", (t) => {
  const fixture = copyRuntimeFixture(t);
  const lockCapturePath = path.join(fixture.dir, "locks.jsonl");
  const notifyCapturePath = path.join(fixture.dir, "notify.log");
  const curlCapturePath = path.join(fixture.dir, "curl.log");
  writeNodeExecutable(path.join(fixture.binDir, "bash"), `
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.length === 1 && path.basename(args[0]) === "run-report-env.sh") {
  const result = spawnSync("/usr/bin/bash", args, { env: process.env, stdio: "inherit" });
  process.exit(result.status === null ? 1 : result.status);
}
fs.appendFileSync(process.env.LOCK_CAPTURE_PATH, JSON.stringify(args) + "\\n");
const command = process.env.MODE === "weekly-prepare" && process.env.FAIL_PREPARE === "1"
  ? [args[0], args[1], "/usr/bin/false"]
  : args;
const result = spawnSync("/usr/bin/bash", command, { env: process.env, stdio: "inherit" });
process.exit(result.status === null ? 1 : result.status);
`);
  writeExecutable(path.join(fixture.binDir, "notify-send"), `#!/bin/sh
printf '%s\n' "$*" >> "$NOTIFY_CAPTURE_PATH"
`);
  writeExecutable(path.join(fixture.binDir, "curl"), `#!/bin/sh
printf '%s\n' "$*" >> "$CURL_CAPTURE_PATH"
exit 99
`);

  const outputDir = path.join(fixture.dir, "pipeline-output");
  const baseEnv = isolatedEnv(fixture, {
    MEETING_DATE: "2026-09-16",
    OUTPUT_DIR: outputDir,
    LOCK_CAPTURE_PATH: lockCapturePath,
    NOTIFY_CAPTURE_PATH: notifyCapturePath,
    CURL_CAPTURE_PATH: curlCapturePath,
  });
  const run = (wrapper, env = baseEnv) => spawnSync(
    "/usr/bin/bash", [path.join(fixture.root, wrapper)], { encoding: "utf8", env }
  );
  const alertPath = path.join(fixture.root, "out/ALERT.log");
  const alertLines = () => fs.existsSync(alertPath)
    ? fs.readFileSync(alertPath, "utf8").trim().split("\n").filter(Boolean)
    : [];

  const prepare = run("run-weekly-prepare-env.sh", { ...baseEnv, FAIL_PREPARE: "1" });
  assert.strictEqual(prepare.status, 1, prepare.stderr);
  assert.strictEqual(alertLines().length, 1);

  const meetingDir = path.join(outputDir, "pipeline", "2026-09-16");
  const { buildWeeklyPipelinePaths, createWeeklyAttempt, recordWeeklyFailure } = require("../weekly-pipeline");
  const state = createWeeklyAttempt({ outputDir, meetingDate: "2026-09-16", reportDepth: 3,
    attemptId: "11111111-1111-4111-8111-111111111111", now: () => "2026-09-16T06:05:00.000Z" });
  recordWeeklyFailure({ paths: buildWeeklyPipelinePaths(outputDir, "2026-09-16"), state,
    stage: "collect", error: new Error("fixture prepare failed"), artifacts: [],
    redmineWriteAttempted: false, serverState: "unchanged",
    retryCommand: "rtk env MEETING_DATE=2026-09-16 ./run-weekly-prepare-env.sh",
    now: () => "2026-09-16T06:06:00.000Z" });
  const failedPublish = run("run-weekly-publish-env.sh");
  assert.strictEqual(failedPublish.status, 0, failedPublish.stderr);
  assert.strictEqual(alertLines().length, 1);

  const missingPublish = run("run-weekly-publish-env.sh", {
    ...baseEnv,
    MEETING_DATE: "2026-09-23",
  });
  assert.notStrictEqual(missingPublish.status, 0, missingPublish.stderr);
  assert.strictEqual(alertLines().length, 2);

  const statusPath = path.join(meetingDir, "status.json");
  const invalidBytes = JSON.stringify({ status: "failed" });
  fs.writeFileSync(statusPath, invalidBytes);
  const invalidPublish = run("run-weekly-publish-env.sh");
  assert.strictEqual(invalidPublish.status, 1, invalidPublish.stderr);
  assert.match(invalidPublish.stderr, /\[weekly\]\[FAIL\].*code=terminal_state_invalid/);
  assert.strictEqual(alertLines().length, 3);
  assert.strictEqual(fs.readFileSync(statusPath, "utf8"), invalidBytes);

  const lockCalls = fs.readFileSync(lockCapturePath, "utf8").trim().split("\n").map(JSON.parse);
  assert.strictEqual(lockCalls.length, 4);
  for (const args of lockCalls) {
    assert.deepStrictEqual(args.slice(0, 4), [
      path.join(fixture.root, "scripts/run-with-lock.sh"),
      path.join(fixture.root, "out/report-run.lock"),
      "node",
      path.join(fixture.root, "index.js"),
    ]);
  }
  assert.strictEqual(fs.readFileSync(notifyCapturePath, "utf8").trim().split("\n").length, 3);
  assert.strictEqual(fs.existsSync(curlCapturePath), false);
});

// 쌍 게시 검토 알림: node(index.js) 대신 지정한 exit status로 끝나는 fake lock 실행기를 쓴다.
function setupReviewNoticeFixture(t) {
  const fixture = copyRuntimeFixture(t);
  const notifyCapturePath = path.join(fixture.dir, "notify.log");
  const curlCapturePath = path.join(fixture.dir, "curl.log");
  writeNodeExecutable(path.join(fixture.binDir, "bash"), `
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.length === 1 && path.basename(args[0]) === "run-report-env.sh") {
  const result = spawnSync("/usr/bin/bash", args, { env: process.env, stdio: "inherit" });
  process.exit(result.status === null ? 1 : result.status);
}
process.exit(Number(process.env.FAKE_INDEX_STATUS || 0));
`);
  writeExecutable(path.join(fixture.binDir, "notify-send"), `#!/bin/sh
printf '%s\\n' "$*" >> "$NOTIFY_CAPTURE_PATH"
`);
  writeExecutable(path.join(fixture.binDir, "curl"), `#!/bin/sh
printf '%s\\n' "$*" >> "$CURL_CAPTURE_PATH"
exit 99
`);
  const outputDir = path.join(fixture.dir, "pair-output");
  const baseEnv = isolatedEnv(fixture, {
    MODE: "weekly-pair-publish",
    OUTPUT_DIR: outputDir,
    NOTIFY_CAPTURE_PATH: notifyCapturePath,
    CURL_CAPTURE_PATH: curlCapturePath,
  });
  delete baseEnv.MEETING_DATE;
  const run = (env = {}) => spawnSync("/usr/bin/bash",
    [path.join(fixture.root, "run-report-env.sh")],
    { encoding: "utf8", env: { ...baseEnv, ...env } });
  const writeReview = (date, body) => {
    const dir = path.join(outputDir, "pairs", date);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "review-needed.json");
    fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
    fs.chmodSync(file, 0o444);
    return dir;
  };
  const alertPath = path.join(fixture.root, "out/ALERT.log");
  const lines = (file, re) => fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").split("\n").filter((l) => re.test(l)) : [];
  return { fixture, run, writeReview, alertPath, notifyCapturePath, curlCapturePath, lines };
}

test("a successful pair publish with review-needed sends one [REVIEW] notice", (t) => {
  const h = setupReviewNoticeFixture(t);
  const dir = h.writeReview("2026-11-04", {
    schemaVersion: 1, meetingDate: "2026-11-04", variant: "2", label: "depth2",
    codes: ["fact_unverified", "issue_count"],
  });
  const result = h.run({ TELEGRAM_BOT_TOKEN: "tg-fixture", TELEGRAM_CHAT_ID: "42" });
  assert.strictEqual(result.status, 0, result.stderr);
  const review = h.lines(h.alertPath, /^\[REVIEW\]/);
  assert.strictEqual(review.length, 1);
  assert.match(review[0],
    /^\[REVIEW\] \d{4}-\d\d-\d\d \d\d:\d\d:\d\d redmine 검토 필요 — 2026-11-04 변형 depth2, 사유 fact_unverified,issue_count \(위키 하단 참고\)$/);
  assert.strictEqual(h.lines(h.alertPath, /^\[ALERT\]/).length, 0);
  const notify = fs.readFileSync(h.notifyCapturePath, "utf8");
  assert.match(notify, /Redmine 검토 필요/);
  assert.match(notify, /\[REVIEW\].*2026-11-04 변형 depth2/);
  assert.doesNotMatch(notify, /critical/);
  assert.match(fs.readFileSync(h.curlCapturePath, "utf8"), /REVIEW/);
  assert.strictEqual(fs.existsSync(path.join(dir, "review-needed.notified")), true);
});

test("a second run for the same meeting date does not resend [REVIEW]", (t) => {
  const h = setupReviewNoticeFixture(t);
  h.writeReview("2026-11-04", { schemaVersion: 1, meetingDate: "2026-11-04", variant: "2", label: "depth2", codes: ["a"] });
  assert.strictEqual(h.run().status, 0);
  assert.strictEqual(h.run().status, 0);
  assert.strictEqual(h.lines(h.alertPath, /^\[REVIEW\]/).length, 1);
  assert.strictEqual(fs.readFileSync(h.notifyCapturePath, "utf8").trim().split("\n").length, 1);
});

test("a successful publish without review-needed sends nothing", (t) => {
  const h = setupReviewNoticeFixture(t);
  const result = h.run();
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(fs.existsSync(h.alertPath), false);
  assert.strictEqual(fs.existsSync(h.notifyCapturePath), false);
});

test("a malformed review-needed.json still sends one [REVIEW] notice and marks it", (t) => {
  const h = setupReviewNoticeFixture(t);
  const dir = h.writeReview("2026-11-04", "{not json");
  const result = h.run();
  assert.strictEqual(result.status, 0, result.stderr);
  const review = h.lines(h.alertPath, /^\[REVIEW\]/);
  assert.strictEqual(review.length, 1);
  // The meeting date falls back to the directory name when the file cannot be read.
  assert.match(review[0], /redmine 검토 필요 — 2026-11-04 \(review-needed\.json 읽기 실패\) \(위키 하단 참고\)$/);
  assert.strictEqual(fs.existsSync(path.join(dir, "review-needed.notified")), true);
  assert.strictEqual(h.run().status, 0);
  assert.strictEqual(h.lines(h.alertPath, /^\[REVIEW\]/).length, 1);
});

test("MEETING_DATE limits the [REVIEW] notice to that meeting date", (t) => {
  const h = setupReviewNoticeFixture(t);
  const other = h.writeReview("2026-10-28", { schemaVersion: 1, meetingDate: "2026-10-28", variant: "3", label: "depth3", codes: ["x"] });
  const mine = h.writeReview("2026-11-04", { schemaVersion: 1, meetingDate: "2026-11-04", variant: "summary", label: "요약본", codes: ["y"] });
  assert.strictEqual(h.run({ MEETING_DATE: "2026-11-04" }).status, 0);
  const review = h.lines(h.alertPath, /^\[REVIEW\]/);
  assert.strictEqual(review.length, 1);
  assert.match(review[0], /— 2026-11-04 변형 요약본, 사유 y \(위키 하단 참고\)$/);
  assert.strictEqual(fs.existsSync(path.join(mine, "review-needed.notified")), true);
  assert.strictEqual(fs.existsSync(path.join(other, "review-needed.notified")), false);
});

test("a failed pair publish sends the [ALERT] line and no [REVIEW] even if review-needed.json exists", (t) => {
  const h = setupReviewNoticeFixture(t);
  const dir = h.writeReview("2026-11-04", { schemaVersion: 1, meetingDate: "2026-11-04", variant: "2", label: "depth2", codes: ["a"] });
  const result = h.run({ FAKE_INDEX_STATUS: "3" });
  assert.strictEqual(result.status, 3, result.stderr);
  assert.strictEqual(h.lines(h.alertPath, /^\[ALERT\]/).length, 1);
  assert.strictEqual(h.lines(h.alertPath, /^\[REVIEW\]/).length, 0);
  assert.match(fs.readFileSync(h.notifyCapturePath, "utf8"), /critical Redmine 보고 실패 MODE=weekly-pair-publish exit=3/);
  assert.strictEqual(fs.existsSync(path.join(dir, "review-needed.notified")), false);
});

// The record is written by the production function, so the wrapper is tested against its real shape.
function writePrepareFailure(h, date, variants) {
  const root = path.join(h.fixture.dir, "pair-output", "pairs", date);
  fs.mkdirSync(root, { recursive: true });
  require("../weekly-report-pair").recordPrepareFailure({ root, date }, { variants });
  return root;
}
const failedAs = (code) => ({ status: "failed", primaryIssueCode: code });

test("a prepared pair with failed reports sends one [ALERT] naming each depth and its cause", (t) => {
  const h = setupReviewNoticeFixture(t);
  const dir = writePrepareFailure(h, "2026-11-04", { 2: failedAs("AI_INPUT_LIMIT"), 3: failedAs("AI_TIMEOUT") });
  const env = { MODE: "weekly-pair-prepare", TELEGRAM_BOT_TOKEN: "tg-fixture", TELEGRAM_CHAT_ID: "42" };
  const result = h.run(env);
  assert.strictEqual(result.status, 0, result.stderr);
  const alerts = h.lines(h.alertPath, /^\[ALERT\]/);
  assert.strictEqual(alerts.length, 1);
  assert.match(alerts[0],
    /^\[ALERT\] \d{4}-\d\d-\d\d \d\d:\d\d:\d\d redmine 주간 보고서 준비 실패 — 2026-11-04 depth3 AI_TIMEOUT, depth2 AI_INPUT_LIMIT \(로그: .*out\/cron\.log\)$/);
  assert.match(fs.readFileSync(h.notifyCapturePath, "utf8"), /critical Redmine 보고서 준비 실패/);
  assert.match(fs.readFileSync(h.curlCapturePath, "utf8"), /depth3 AI_TIMEOUT/);
  assert.strictEqual(fs.existsSync(path.join(dir, "prepare-failed.notified")), true);
  assert.strictEqual(h.run(env).status, 0);
  assert.strictEqual(h.lines(h.alertPath, /^\[ALERT\]/).length, 1);
});

test("the preparation alert adds the AI error behind a rejected report", (t) => {
  const h = setupReviewNoticeFixture(t);
  const dir = path.join(h.fixture.dir, "pair-output", "pairs", "2026-11-04");
  fs.mkdirSync(path.join(dir, "run"), { recursive: true });
  fs.writeFileSync(path.join(dir, "run", "source-selection.json"), '{"errorCode":"AI_MODEL_UNAVAILABLE"}');
  writePrepareFailure(h, "2026-11-04", { 2: failedAs("AI_TIMEOUT"),
    3: { ...failedAs("source_selection_detail_missing"), validationPath: path.join(dir, "run", "validation.001.json") } });
  assert.strictEqual(h.run({ MODE: "weekly-pair-prepare" }).status, 0);
  assert.match(h.lines(h.alertPath, /^\[ALERT\]/)[0],
    /— 2026-11-04 depth3 source_selection_detail_missing \(AI 오류: AI_MODEL_UNAVAILABLE\), depth2 AI_TIMEOUT \(로그/);
});

test("a preparation failure is announced only by prepare and only for the requested meeting date", (t) => {
  const h = setupReviewNoticeFixture(t);
  writePrepareFailure(h, "2026-10-28", { 2: { status: "ready" }, 3: failedAs("AI_TIMEOUT") });
  assert.strictEqual(h.run({ MODE: "weekly-pair-send" }).status, 0);
  assert.strictEqual(h.run({ MODE: "weekly-pair-prepare", MEETING_DATE: "2026-11-04" }).status, 0);
  assert.strictEqual(fs.existsSync(h.alertPath), false);
  assert.strictEqual(h.run({ MODE: "weekly-pair-prepare", MEETING_DATE: "2026-10-28" }).status, 0);
  assert.match(h.lines(h.alertPath, /^\[ALERT\]/)[0], /— 2026-10-28 depth3 AI_TIMEOUT \(로그/);
});

test("an unreadable preparation failure record is still announced", (t) => {
  const h = setupReviewNoticeFixture(t);
  const dir = path.join(h.fixture.dir, "pair-output", "pairs", "2026-11-04");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "prepare-failed.json"), "{not json");
  assert.strictEqual(h.run({ MODE: "weekly-pair-prepare" }).status, 0);
  assert.match(h.lines(h.alertPath, /^\[ALERT\]/)[0], /— 2026-11-04 \(prepare-failed\.json 읽기 실패\) \(로그/);
});

test('artifact indexing runs after success and failure without changing wrapper alerts or exit status', t => {
  const h = setupReviewNoticeFixture(t);
  const marker = path.join(h.fixture.dir, 'artifact-index-called');
  fs.writeFileSync(path.join(h.fixture.root, 'scripts/artifact-index.js'),
    `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'called\\n'); process.exit(9);\n`);
  const success = h.run();
  assert.equal(success.status, 0, success.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'called\n');
  const failure = h.run({ FAKE_INDEX_STATUS: '3' });
  assert.equal(failure.status, 3, failure.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'called\ncalled\n');
  assert.equal(h.lines(h.alertPath, /^\[ALERT\]/).length, 1);
  assert.match(failure.stderr, /\[ALERT\].*MODE=weekly-pair-publish exit=3/);
  assert.equal(h.lines(h.alertPath, /^\[REVIEW\]/).length, 0);
});

test("weekly-draft-auto runs the automatic draft for the meeting date, with the bot token, and alerts on failure", (t) => {
  const fixture = copyRuntimeFixture(t);
  const capturePath = path.join(fixture.dir, "capture.json");
  fs.writeFileSync(path.join(fixture.root, "scripts/weekly-draft.js"), `
    exports.main = async (argv) => {
      require("node:fs").writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv, token: process.env.SLACK_BOT_TOKEN }));
      return Number(process.env.FAKE_AUTO_STATUS);
    };
  `);
  for (const command of ["notify-send", "curl"]) writeExecutable(path.join(fixture.binDir, command), "#!/bin/sh\nexit 0\n");
  fs.mkdirSync(path.join(fixture.homeDir, ".repowire"));
  fs.writeFileSync(path.join(fixture.homeDir, ".repowire/config.yaml"), "slack:\n  bot_token: xoxb-fixture-repowire\n");
  const run = (status) => spawnSync("/usr/bin/bash", [path.join(fixture.root, "run-report-env.sh")], {
    encoding: "utf8", env: isolatedEnv(fixture, { MODE: "weekly-draft-auto", MEETING_DATE: "2026-12-16", FAKE_AUTO_STATUS: status }),
  });
  const alertPath = path.join(fixture.root, "out/ALERT.log");
  const success = run("0");
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(capturePath, "utf8")), { argv: ["auto", "2026-12-16"], token: "xoxb-fixture-repowire" });
  assert.equal(fs.existsSync(alertPath), false);
  assert.equal(run("1").status, 1);
  assert.match(fs.readFileSync(alertPath, "utf8"), /MODE=weekly-draft-auto exit=1/);
});

test("a settings file that cannot be loaded alerts once before any report runs", (t) => {
  const fixture = copyRuntimeFixture(t);
  const pushes = path.join(fixture.dir, "curl.log");
  writeExecutable(path.join(fixture.binDir, "curl"), `#!/bin/sh\necho called >> "${pushes}"\n`);
  writeExecutable(path.join(fixture.binDir, "notify-send"), "#!/bin/sh\nexit 0\n");
  fs.mkdirSync(path.join(fixture.homeDir, ".repowire"));
  fs.writeFileSync(path.join(fixture.homeDir, ".repowire/config.yaml"), "telegram:\n  bot_token: tg-token\n  chat_id: 42\n");
  writeFixtureEnv(fixture.root, "MODE=wrong\nPAGE_SUFFIX=주간 회의\n");
  const result = spawnSync("/usr/bin/bash", [path.join(fixture.root, "run-weekly-pair-env.sh"), "prepare"], {
    encoding: "utf8", env: isolatedEnv(fixture),
  });
  assert.equal(result.status, 127, result.stderr);
  const alerts = fs.readFileSync(path.join(fixture.root, "out/ALERT.log"), "utf8").trim().split("\n");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /^\[ALERT\] .*설정\(\.env\)을 읽지 못해 멈춤 — MODE=weekly-pair-prepare exit=127 /);
  assert.equal(fs.readFileSync(pushes, "utf8"), "called\n");
});
