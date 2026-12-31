const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { holdFileLock } = require("./helpers/report-run-fixture");

const projectRoot = path.resolve(__dirname, "../..");
const STUB = 'console.log(JSON.stringify({ argv: process.argv.slice(2), fromEnvFile: process.env.DRAFT_ENV_MARKER || null, notionKey: process.env.NOTION_API_KEY ? "set" : "unset", slackToken: process.env.SLACK_BOT_TOKEN }));\n';

function checkout(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-wrapper-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "checkout");
  const home = path.join(dir, "home");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(home);
  for (const name of ["run-weekly-draft-env.sh", "scripts/run-with-lock.sh", "scripts/notion-key.sh"]) {
    fs.copyFileSync(path.join(projectRoot, name), path.join(root, name));
    fs.chmodSync(path.join(root, name), 0o755);
  }
  fs.writeFileSync(path.join(root, "scripts", "weekly-draft.js"), STUB);
  const run = (args, env = {}) => spawnSync(path.join(root, "run-weekly-draft-env.sh"), args, {
    cwd: os.tmpdir(), encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, ...env },
  });
  return { root, home, run };
}

test("the wrapper loads .env and passes arguments through", (t) => {
  const c = checkout(t);
  fs.writeFileSync(path.join(c.root, ".env"), "DRAFT_ENV_MARKER=from-env-file\n");
  const result = c.run(["status", "--x"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { argv: ["status", "--x"], fromEnvFile: "from-env-file", notionKey: "unset" });
});

test("NOTION_API_KEY is read from ~/.bashrc without running the rest of that line", (t) => {
  const c = checkout(t);
  fs.writeFileSync(path.join(c.home, ".bashrc"), 'export NOTION_API_KEY="k1"; echo SHOULD_NOT_RUN\n');
  const result = c.run(["status"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.includes("SHOULD_NOT_RUN"), false);
  assert.equal(JSON.parse(result.stdout).notionKey, "set");
});

test("start, seed, publish, auto and link exit 75 when the report lock is held", (t) => {
  const c = checkout(t);
  assert.equal(c.run(["start"]).status, 0);          // 잠금이 없으면 실행된다 (75가 잠금 때문임을 보이는 대조)
  holdFileLock(t, path.join(c.root, "out", "report-run.lock"));
  assert.equal(c.run(["start"]).status, 75);
  assert.equal(c.run(["publish", "2026-12-16"]).status, 75);
  assert.equal(c.run(["seed", "2026-12-16", "--final", "source.md"]).status, 75);
  assert.equal(c.run(["auto", "--no-publish"]).status, 75);
  assert.equal(c.run(["link", "2026-12-16"]).status, 75);
  const status = c.run(["status"]);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout).argv, ["status"]);
});

test("auto reads the Slack bot token from the Repowire settings when the environment has none", (t) => {
  const c = checkout(t);
  const token = (args, env) => { const r = c.run(args, env); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout).slackToken; };
  assert.equal(token(["auto"]), undefined);
  fs.mkdirSync(path.join(c.home, ".repowire"));
  const write = (value) => fs.writeFileSync(path.join(c.home, ".repowire", "config.yaml"), `telegram:\n  bot_token: other\nslack:\n  bot_token: ${value}\nweb:\n  bot_token: later\n`);
  write('"xoxb-fixture"');
  assert.equal(token(["auto", "2026-12-16"]), "xoxb-fixture");
  assert.equal(token(["auto"], { SLACK_BOT_TOKEN: "from-env" }), "from-env");
  assert.equal(token(["status"]), undefined);
  write("null");
  assert.equal(token(["auto"]) || "", "");
});

test("the wrapper runs commands in Asia/Seoul time", (t) => {
  const c = checkout(t);
  fs.writeFileSync(path.join(c.root, "scripts", "weekly-draft.js"), "console.log(JSON.stringify({ tz: process.env.TZ }));\n");
  const result = c.run(["status"], { TZ: "UTC" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).tz, "Asia/Seoul");
});
