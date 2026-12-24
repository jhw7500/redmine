const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const source = fs.readFileSync(path.resolve(__dirname, "../../scripts/redmine-alert.sh"), "utf8");
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// 스크립트의 ROOT는 실제 checkout을 가리키는 고정 경로라, 임시 폴더로 바꾼 사본만 실행한다.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "redmine-alert-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "out"));
  const script = path.join(root, "redmine-alert.sh");
  const isolated = source.replace(/^ROOT=.*$/m, `ROOT='${root}'`);
  assert.ok(isolated.includes(`\nROOT='${root}'\n`), "ROOT 치환 실패");
  fs.writeFileSync(script, isolated);
  return {
    root,
    log: path.join(root, "out", "ALERT.log"),
    ack: path.join(root, "out", "ALERT.ack"),
    run(args = [], env = {}) {
      const result = spawnSync("bash", [script, ...args], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      });
      assert.strictEqual(result.status, 0, result.stderr);
      return result.stdout;
    },
  };
}

// 래퍼와 같은 KST 시각 표기. ageMs만큼 과거의 알림 한 줄을 만든다.
function alertLine(ageMs, text) {
  const stamp = new Date(Date.now() - ageMs).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" });
  return `[ALERT] ${stamp} ${text}`;
}

function writeLog(f, lines) {
  fs.writeFileSync(f.log, lines.map((line) => `${line}\n`).join(""));
}

test("7일이 지난 미확인 알림은 출력하지 않고 로그 원본은 그대로 둔다", (t) => {
  const f = fixture(t);
  writeLog(f, [alertLine(30 * DAY, "old"), alertLine(7 * DAY + HOUR, "just-expired")]);
  const before = fs.readFileSync(f.log);
  assert.strictEqual(f.run(), "");
  assert.deepStrictEqual(fs.readFileSync(f.log), before);
});

test("7일 이내 알림은 건수와 함께 출력한다", (t) => {
  const f = fixture(t);
  writeLog(f, [alertLine(30 * DAY, "old"), alertLine(7 * DAY - HOUR, "still-valid"), alertLine(HOUR, "fresh")]);
  const output = f.run();
  assert.match(output, /실패 2건/);
  assert.match(output, /still-valid/);
  assert.match(output, /fresh/);
  assert.doesNotMatch(output, /\bold\b/);
});

test("월 1회 크론의 알림은 다음 회차가 도는 31일까지 출력한다", (t) => {
  const f = fixture(t);
  const text = "redmine 월간 회의 페이지 생성 실패 — exit=1";
  writeLog(f, [alertLine(31 * DAY + HOUR, `${text} (지난달)`), alertLine(31 * DAY - HOUR, `${text} (이번 달)`), alertLine(8 * DAY, "weekly")]);
  const output = f.run();
  assert.match(output, /실패 1건/);
  assert.match(output, /이번 달/);
});

test("기준 시각은 셸의 TZ와 무관하게 KST로 계산한다", (t) => {
  const f = fixture(t);
  writeLog(f, [alertLine(7 * DAY + HOUR, "just-expired"), alertLine(7 * DAY - HOUR, "still-valid")]);
  for (const TZ of ["Pacific/Kiritimati", "Etc/GMT+12"]) {
    const output = f.run([], { TZ });
    assert.match(output, /실패 1건/, TZ);
    assert.match(output, /still-valid/, TZ);
  }
});

test("시각을 읽을 수 없는 줄은 숨기지 않는다", (t) => {
  const f = fixture(t);
  writeLog(f, [alertLine(30 * DAY, "old"), "시각 없는 줄"]);
  const output = f.run();
  assert.match(output, /실패 1건/);
  assert.match(output, /시각 없는 줄/);
});

test("기준 시각 계산이 실패하면 미확인 알림을 전부 출력한다", (t) => {
  const f = fixture(t);
  const bin = path.join(f.root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "date"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeLog(f, [alertLine(30 * DAY, "old"), alertLine(HOUR, "fresh")]);
  assert.match(f.run([], { PATH: `${bin}:${process.env.PATH}` }), /실패 2건/);
});

test("알림을 고르는 명령이 실패하면 미확인 알림을 전부 출력한다", (t) => {
  const f = fixture(t);
  const bin = path.join(f.root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "awk"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  writeLog(f, [alertLine(30 * DAY, "old"), alertLine(HOUR, "fresh")]);
  assert.match(f.run([], { PATH: `${bin}:${process.env.PATH}` }), /실패 2건/);
});

test("--ack 뒤에는 새로 쌓인 알림만 출력한다", (t) => {
  const f = fixture(t);
  writeLog(f, [alertLine(30 * DAY, "old"), alertLine(HOUR, "acked")]);
  f.run(["--ack"]);
  assert.strictEqual(fs.readFileSync(f.ack, "utf8").trim(), "2");
  assert.strictEqual(f.run(), "");
  fs.appendFileSync(f.log, `${alertLine(0, "new-failure")}\n`);
  const output = f.run();
  assert.match(output, /실패 1건/);
  assert.match(output, /new-failure/);
});
