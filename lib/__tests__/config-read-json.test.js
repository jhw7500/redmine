const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  loadConfig,
  partitionConfiguredRepos,
  readJsonFile,
  resolveChoice,
} = require("../config");

function withEnv(values, callback) {
  const saved = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]])
  );
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return callback();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-config-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the answer session opens unless it is turned off", () => {
  for (const [value, expected] of [[undefined, "on"], ["", "on"], ["on", "on"], ["off", "off"], ["OFF", "off"], ["0", "off"], ["false", "off"], [" ", "off"]]) {
    withEnv({ MODE: "collect", WEEKLY_ANSWER_SESSION: value }, () => {
      assert.strictEqual(loadConfig().env.weeklyAnswerSession, expected, String(value));
    });
  }
});

test("source selection is explicit, fallback is configurable, and typos fail closed", () => {
  withEnv({MODE:'collect',AI_GENERATION_METHOD:undefined,SOURCE_SELECTION_FALLBACK:undefined}, () => {
    assert.strictEqual(loadConfig().env.aiGenerationMethod,'freeform');
    assert.strictEqual(loadConfig().env.sourceSelectionFallback,true);
    process.env.AI_GENERATION_METHOD = 'source_selection';
    process.env.SOURCE_SELECTION_FALLBACK = '0';
    assert.strictEqual(loadConfig().env.aiGenerationMethod,'source_selection');
    assert.strictEqual(loadConfig().env.sourceSelectionFallback,false);
    process.env.AI_GENERATION_METHOD = 'typo';
    assert.throws(()=>loadConfig(),/Invalid AI_GENERATION_METHOD/);
    process.env.AI_GENERATION_METHOD = 'source_selection';
    process.env.SOURCE_SELECTION_FALLBACK = 'typo';
    assert.throws(()=>loadConfig(),/Invalid SOURCE_SELECTION_FALLBACK/);
  });
});

// cron 로그에는 스택 트레이스만 남아 "무엇을 읽다 실패했는지"가 드러나지 않았다.
// 파일 경로와 사유가 메시지 첫 줄에 있어야 한다.
test("a missing config file names the file and the reason", () => {
  withTempDir((dir) => {
    const missing = path.join(dir, "repo-config.json");
    assert.throws(
      () => readJsonFile(missing, "저장소 설정"),
      (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /저장소 설정 로드 실패/);
        assert.ok(err.message.includes(missing), "메시지에 파일 경로가 있어야 한다");
        assert.match(err.message, /파일이 없습니다/);
        return true;
      }
    );
  });
});

test("a broken JSON file reports a parse failure, not a raw SyntaxError", () => {
  withTempDir((dir) => {
    const broken = path.join(dir, "translation-rules.json");
    fs.writeFileSync(broken, '{"pattern": ', "utf8");

    assert.throws(
      () => readJsonFile(broken, "번역 규칙"),
      (err) => {
        assert.ok(err instanceof Error);
        assert.ok(!(err instanceof SyntaxError), "가공되지 않은 SyntaxError가 새어나오면 안 된다");
        assert.match(err.message, /번역 규칙 JSON 파싱 실패/);
        assert.ok(err.message.includes(broken));
        return true;
      }
    );
  });
});

test("a valid file is parsed and returned unchanged", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "ok.json");
    fs.writeFileSync(file, JSON.stringify({ repos: { a: { path: "/tmp/a" } } }), "utf8");

    assert.deepStrictEqual(readJsonFile(file, "저장소 설정"), {
      repos: { a: { path: "/tmp/a" } },
    });
  });
});

test("repository filtering retains unavailable entries for open-status verification", () => {
  const configured = {
    available: { path: "/repos/available" },
    missing: { path: "/repos/missing" },
  };
  const result = partitionConfiguredRepos(
    configured,
    (gitPath) => gitPath === "/repos/available/.git"
  );

  assert.deepStrictEqual(result.repos, { available: configured.available });
  assert.deepStrictEqual(result.unavailableRepos, {
    missing: {
      ...configured.missing,
      gitPath: "/repos/missing/.git",
      reason: ".git entry not found",
    },
  });
});

test("a directory given instead of a file still yields a labelled error", () => {
  withTempDir((dir) => {
    assert.throws(
      () => readJsonFile(dir, "저장소 설정"),
      (err) => {
        assert.match(err.message, /저장소 설정 로드 실패/);
        return true;
      }
    );
  });
});

// 종전에는 이 경로가 process.exit(1) 이라, 이 모듈을 로드한 테스트 러너가 진단 기회
// 없이 그 자리에서 죽었다. 던지기만 하고 종료는 호출자(main)가 정한다.
test("update mode without a Redmine API key throws instead of killing the process", () => {
  const saved = {
    key: process.env.REDMINE_API_KEY,
    mode: process.env.MODE,
  };
  try {
    delete process.env.REDMINE_API_KEY;
    process.env.MODE = "update";

    assert.throws(() => loadConfig(), /REDMINE_API_KEY/);
  } finally {
    if (saved.key === undefined) delete process.env.REDMINE_API_KEY;
    else process.env.REDMINE_API_KEY = saved.key;
    if (saved.mode === undefined) delete process.env.MODE;
    else process.env.MODE = saved.mode;
  }
});

test("collect mode loads without a Redmine API key", () => {
  const saved = {
    key: process.env.REDMINE_API_KEY,
    mode: process.env.MODE,
  };
  try {
    delete process.env.REDMINE_API_KEY;
    process.env.MODE = "collect";

    const config = loadConfig();
    assert.strictEqual(config.env.mode, "collect");
    // loadConfig 는 ROOT(= lib/..) 기준으로 설정 파일을 찾으므로 실행 CWD 와 무관하다
    // (다른 디렉터리에서 실행해도 통과함을 확인). repos 는 .git 존재 여부로 걸러져
    // 클린 체크아웃에서는 비어 있을 수 있으니, 그 필터를 타지 않는 categories 로
    // "설정 파일이 실제로 읽혔는지"를 확인한다.
    assert.ok(
      Object.keys(config.categories).length > 0,
      "카테고리 설정이 로드되어야 한다"
    );
  } finally {
    if (saved.key === undefined) delete process.env.REDMINE_API_KEY;
    else process.env.REDMINE_API_KEY = saved.key;
    if (saved.mode === undefined) delete process.env.MODE;
    else process.env.MODE = saved.mode;
  }
});

test("revalidate exposes RUN_ID without requiring a Redmine key", () => {
  const attemptId = "11111111-1111-4111-8111-111111111111";
  withEnv({ MODE: "revalidate", RUN_ID: attemptId, REDMINE_API_KEY: undefined }, () => {
    const config = loadConfig();
    assert.strictEqual(config.env.mode, "revalidate");
    assert.strictEqual(config.env.runId, attemptId);
  });
});

test("the repositories to leave out of the uncollected notice are a trimmed comma list, empty by default", () => {
  for (const [value, expected] of [[undefined, []], ["", []], [" tool-a, tool-b ,,", ["tool-a", "tool-b"]]]) {
    withEnv({ UNCOLLECTED_REPOS_IGNORE: value }, () => {
      assert.deepStrictEqual(loadConfig().env.uncollectedReposIgnore, expected, String(value));
    });
  }
});

test("run artifact retention has a 90-day dry-run default", () => {
  withEnv({
    MODE: "prune",
    RUN_ARTIFACT_RETENTION_DAYS: undefined,
    PRUNE_APPLY: undefined,
    REDMINE_API_KEY: undefined,
  }, () => {
    const config = loadConfig();
    assert.strictEqual(config.env.runArtifactRetentionDays, 90);
    assert.strictEqual(config.env.pruneApply, false);
  });
});

test("run artifact retention accepts an explicit age and apply flag", () => {
  withEnv({
    MODE: "prune",
    RUN_ARTIFACT_RETENTION_DAYS: "30",
    PRUNE_APPLY: "1",
    REDMINE_API_KEY: undefined,
  }, () => {
    const config = loadConfig();
    assert.strictEqual(config.env.runArtifactRetentionDays, 30);
    assert.strictEqual(config.env.pruneApply, true);
  });
});

test("run artifact retention rejects a zero-day policy", () => {
  withEnv({
    MODE: "prune",
    RUN_ARTIFACT_RETENTION_DAYS: "0",
    PRUNE_APPLY: undefined,
    REDMINE_API_KEY: undefined,
  }, () => {
    assert.throws(() => loadConfig(), /RUN_ARTIFACT_RETENTION_DAYS.*양의 정수/);
  });
});

function withAiEnv(values, callback) {
  const keys = [
    "MODE",
    "AI_PROVIDER",
    "AI_MODEL",
    "AI_EFFORT",
    "AI_GENERATION_SCOPE",
    "AI_MAX_INPUT_CHARS",
    "AI_TIMEOUT_MS",
    "AI_MAX_BUDGET_USD",
    "CLAUDE_CLI",
    "CODEX_CLI",
    "AI_QUOTA_FALLBACK_PROVIDER",
    "AI_QUOTA_FALLBACK_MODEL",
  ];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    process.env.MODE = "collect";
    for (const [key, value] of Object.entries(values)) process.env[key] = value;
    return callback();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test("AI execution budget has low-cost fail-closed defaults", () => {
  withAiEnv({}, () => {
    const config = loadConfig();

    assert.strictEqual(config.env.aiProvider, "claude");
    assert.strictEqual(config.env.aiGenerationScope, "whole");
    assert.strictEqual(config.env.aiModel, "sonnet");
    assert.strictEqual(config.env.aiEffort, "low");
    assert.strictEqual(config.env.aiMaxInputChars, 150000);
    assert.strictEqual(config.env.aiTimeoutMs, 300000);
    assert.strictEqual(config.env.aiMaxBudgetUsd, null);
    assert.strictEqual(config.env.codexCli, "codex");
  });
});

test("AI execution budget accepts explicit environment overrides", () => {
  withAiEnv(
    {
      AI_PROVIDER: "claude",
      AI_MODEL: "haiku",
      AI_EFFORT: "medium",
      AI_GENERATION_SCOPE: "project",
      AI_MAX_INPUT_CHARS: "75000",
      AI_TIMEOUT_MS: "120000",
      AI_MAX_BUDGET_USD: "0.25",
      CLAUDE_CLI: "/opt/claude",
    },
    () => {
      const config = loadConfig();

      assert.strictEqual(config.env.aiProvider, "claude");
      assert.strictEqual(config.env.aiModel, "haiku");
      assert.strictEqual(config.env.aiEffort, "medium");
      assert.strictEqual(config.env.aiGenerationScope, "project");
      assert.strictEqual(config.env.aiMaxInputChars, 75000);
      assert.strictEqual(config.env.aiTimeoutMs, 120000);
      assert.strictEqual(config.env.aiMaxBudgetUsd, 0.25);
      assert.strictEqual(config.env.claudeCli, "/opt/claude");
    }
  );
});

test("Codex selection uses its own model and CLI defaults", () => {
  withAiEnv({ AI_PROVIDER: "codex" }, () => {
    const config = loadConfig();

    assert.strictEqual(config.env.aiProvider, "codex");
    assert.strictEqual(config.env.aiModel, "gpt-5.6-sol");
    assert.strictEqual(config.env.codexCli, "codex");
  });
});

test("quota fallback provider and model are explicit optional settings", () => {
  withAiEnv({AI_PROVIDER:"codex"},()=>{
    const config=loadConfig();
    assert.strictEqual(config.env.aiQuotaFallbackProvider,null);
    assert.strictEqual(config.env.aiQuotaFallbackModel,null);
  });
  withAiEnv({AI_PROVIDER:"codex",AI_QUOTA_FALLBACK_PROVIDER:"claude",AI_QUOTA_FALLBACK_MODEL:"opus"},()=>{
    const config=loadConfig();
    assert.strictEqual(config.env.aiQuotaFallbackProvider,"claude");
    assert.strictEqual(config.env.aiQuotaFallbackModel,"opus");
  });
  withAiEnv({AI_QUOTA_FALLBACK_PROVIDER:"gemini"},()=>{
    assert.throws(()=>loadConfig(),/AI_QUOTA_FALLBACK_PROVIDER/);
  });
});

test("invalid AI provider and generation scope fail before spawn", () => {
  withAiEnv({ AI_PROVIDER: "gemini" }, () => {
    assert.throws(() => loadConfig(), /AI_PROVIDER/);
  });
  withAiEnv({ AI_GENERATION_SCOPE: "auto" }, () => {
    assert.throws(() => loadConfig(), /AI_GENERATION_SCOPE/);
  });
});

test("invalid AI numeric budgets fail before a report run starts", () => {
  withAiEnv({ AI_MAX_INPUT_CHARS: "0" }, () => {
    assert.throws(() => loadConfig(), /AI_MAX_INPUT_CHARS/);
  });
  withAiEnv({ AI_TIMEOUT_MS: "not-a-number" }, () => {
    assert.throws(() => loadConfig(), /AI_TIMEOUT_MS/);
  });
  withAiEnv({ AI_MAX_BUDGET_USD: "-1" }, () => {
    assert.throws(() => loadConfig(), /AI_MAX_BUDGET_USD/);
  });
});

test("blank AI model and invalid configured effort fail before spawn", () => {
  withAiEnv({ AI_MODEL: "   " }, () => {
    assert.throws(() => loadConfig(), /AI_MODEL/);
  });
  assert.throws(
    () => resolveChoice(undefined, ["low", "medium"], "turbo", "AI_EFFORT"),
    /AI_EFFORT/
  );
});
