const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const script = path.resolve(__dirname, "../../scripts/weekly-draft.js");
const FINAL = '#### <span style="color:blue">조현우</span>\n\n- PIM\n  - sample-app 1.2.3.4 릴리스, 시작 시간 7.5초\n';
const CANDIDATE = '#### <span style="color:blue">조현우</span>\n\n- PIM\n  - sample-app 1.2.3.4 릴리스, 응답 지연 12.25 ms\n';

function fixture(t) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-cli-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: os.tmpdir(), encoding: "utf8", env: { ...process.env, OUTPUT_DIR: out, AUTO_APPROVE: "", WIKI_URL: "", MODE: "" },
  });
  const write = (name, text) => { const file = path.join(out, name); fs.writeFileSync(file, text); return file; };
  return { out, run, write };
}

test("an unknown or missing command prints usage and exits 64", (t) => {
  const f = fixture(t);
  for (const args of [[], ["nope"], ["seed"], ["seed", "2026-12-09"]]) {
    const result = f.run(...args);
    assert.equal(result.status, 64, args.join(" "));
    assert.match(result.stderr, /사용법: node scripts\/weekly-draft\.js/);
  }
});

test("seed then status shows the week as 이관 and writes INDEX.md", (t) => {
  const f = fixture(t);
  assert.equal(f.run("seed", "2026-12-09", "--final", f.write("final-src.md", FINAL)).status, 0);
  const status = f.run("status");
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /\| 2026-12-09 \| 이관 \| - \| - \| - \| - \| 2 \|/);
  assert.ok(fs.existsSync(path.join(f.out, "weekly", "INDEX.md")));
});

test("seed rejects a meeting date that is not a date and writes nothing", (t) => {
  const f = fixture(t);
  const result = f.run("seed", "../2026-12-09", "--final", f.write("final-src.md", FINAL));
  assert.equal(result.status, 64);
  assert.equal(fs.existsSync(path.join(f.out, "weekly")), false);
  assert.deepEqual(fs.readdirSync(f.out), ["final-src.md"]);
});

test("score compares a candidate with the stored final and can write the result", (t) => {
  const f = fixture(t);
  f.run("seed", "2026-12-09", "--final", f.write("final-src.md", FINAL));
  const outFile = path.join(f.out, "score.md");
  const result = f.run("score", "2026-12-09", "--candidate", f.write("candidate.md", CANDIDATE), "--out", outFile);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /- 버전 재현: 1\/1/);
  assert.match(result.stdout, /- 소수 수치 재현: 0\/1/);
  const written = fs.readFileSync(outFile, "utf8");
  assert.ok(written.startsWith("# 채점 결과\n"));
  assert.ok(result.stdout.endsWith(written));   // loadConfig()가 stdout 앞쪽에 자기 줄을 쓴다
  const missing = f.run("score", "2026-12-16", "--candidate", path.join(f.out, "candidate.md"));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /final\.md가 없다/);
});

test("eval-prepare prints the bundle folder for a week that has a snapshot and a final", (t) => {
  const f = fixture(t);
  f.run("seed", "2026-12-09", "--final", f.write("final-src.md", FINAL), "--snapshot", f.write("snap.json", "{}"));
  const result = f.run("eval-prepare", "2026-12-09");
  assert.equal(result.status, 0, result.stderr);
  const dir = result.stdout.trim().split("\n").pop();
  assert.ok(dir.startsWith(path.join(f.out, "weekly", "_eval", "2026-12-09")), dir);
  assert.ok(fs.existsSync(path.join(dir, "input", "snapshot.json")));
});

test("check always exits 0 once it ran, and 1 when there is no draft", (t) => {
  const f = fixture(t);
  assert.equal(f.run("check", "2026-12-16").status, 1);
  const dir = path.join(f.out, "weekly", "2026-12-16");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "draft.md"), "- PIM\n  - 근거 없는 수치 12.5\n");
  const result = f.run("check", "2026-12-16");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /근거표에 없는 수치: 1/);
  assert.ok(fs.existsSync(path.join(dir, "check.md")));
});
