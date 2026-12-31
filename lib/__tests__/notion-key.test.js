const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "../..");
// 래퍼마다 마지막에 실행하는 스크립트. 시험에서는 받은 환경값만 출력하는 것으로 바꿔 둔다.
const WRAPPERS = [
  { wrapper: "run-weekly-draft-env.sh", args: ["status"], entry: "scripts/weekly-draft.js" },
  { wrapper: "run-report-env.sh", args: [], entry: "index.js" },
  { wrapper: "run-depth-test.sh", args: [], entry: "scripts/depth-test.js" },
];
const STUB = 'console.log("STUB " + JSON.stringify({ key: process.env.NOTION_API_KEY ?? null, other: process.env.OTHER_SERVICE_KEY ?? null }));\n';

function checkout(t, { wrapper, args, entry }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notion-key-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "checkout");
  const home = path.join(dir, "home");
  fs.cpSync(path.join(projectRoot, "scripts"), path.join(root, "scripts"), { recursive: true });
  fs.copyFileSync(path.join(projectRoot, wrapper), path.join(root, wrapper));
  fs.writeFileSync(path.join(root, entry), STUB);
  // 고정 경로가 남아 있으면 실제 저장소의 스크립트가 AI를 부른다. 실행하기 전에 막는다.
  assert.equal(fs.readFileSync(path.join(root, wrapper), "utf8").includes("/opencode/projects/redmine"), false, `${wrapper} must run its own checkout`);
  fs.mkdirSync(path.join(home, ".config", "jhw-env"), { recursive: true });
  return ({ secrets, bashrc, env = {} }) => {
    for (const [file, text] of [[".config/jhw-env/secrets.env", secrets], [".bashrc", bashrc]]) {
      fs.rmSync(path.join(home, file), { force: true });
      if (text !== undefined) fs.writeFileSync(path.join(home, file), text);
    }
    const result = spawnSync("/usr/bin/bash", [path.join(root, wrapper), ...args], {
      cwd: os.tmpdir(), encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, ...env },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /SHOULD_NOT_RUN/);
    return JSON.parse(result.stdout.match(/^STUB (.*)$/m)[1]);
  };
}

for (const target of WRAPPERS) {
  test(`${target.wrapper} looks for NOTION_API_KEY in the new key file, then in ~/.bashrc`, (t) => {
    const run = checkout(t, target);
    const secrets = 'export NOTION_API_KEY="from-secrets"\n';
    const bashrc = 'export NOTION_API_KEY="from-bashrc"\n';
    assert.equal(run({ secrets }).key, "from-secrets");
    assert.equal(run({ bashrc }).key, "from-bashrc");
    assert.equal(run({ secrets, bashrc }).key, "from-secrets");
    assert.equal(run({}).key, null);
    assert.equal(run({ secrets, bashrc, env: { NOTION_API_KEY: "from-env" } }).key, "from-env");
  });

  test(`${target.wrapper} takes only the key's value from either file`, (t) => {
    const run = checkout(t, target);
    const line = 'export OTHER_SERVICE_KEY="other"\nexport NOTION_API_KEY="k;1 2"; echo SHOULD_NOT_RUN\n';
    assert.deepEqual(run({ secrets: line }), { key: "k;1 2", other: null });
    assert.deepEqual(run({ bashrc: line }), { key: "k;1 2", other: null });
  });

  test(`${target.wrapper} skips commented and empty values in the new key file`, (t) => {
    const run = checkout(t, target);
    const bashrc = 'export NOTION_API_KEY="from-bashrc"\n';
    const old = '#export NOTION_API_KEY="old"\n# export NOTION_API_KEY="older"\n';
    assert.equal(run({ secrets: `${old}export NOTION_API_KEY="from-secrets"\n${old}`, bashrc }).key, "from-secrets");
    assert.equal(run({ secrets: old, bashrc }).key, "from-bashrc");
    assert.equal(run({ secrets: 'export NOTION_API_KEY=""\n', bashrc }).key, "from-bashrc");
  });
}
