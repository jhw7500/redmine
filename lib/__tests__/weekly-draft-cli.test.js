const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { startWikiServer } = require("./helpers/wiki-server");

const { holdFileLock } = require("./helpers/report-run-fixture");

// 셸에 실제 키가 있어도 시험이 Notion을 부르지 않게 한다.
// 자동 초안의 보호 조건이 깨져도 실제 위키와 Claude에 닿지 않게 한다. 위키 시험은 REDMINE_BASE_URL을 따로 준다.
const CHILD_ENV = { ...process.env, NOTION_API_KEY: "", REDMINE_API_KEY: "", REDMINE_BASE_URL: "http://127.0.0.1:9", CLAUDE_CLI: "/bin/false" };
const script = path.resolve(__dirname, "../../scripts/weekly-draft.js");
const FINAL = '#### <span style="color:blue">조현우</span>\n\n- PIM\n  - sample-app 1.2.3.4 릴리스, 시작 시간 7.5초\n';
const CANDIDATE = '#### <span style="color:blue">조현우</span>\n\n- PIM\n  - sample-app 1.2.3.4 릴리스, 응답 지연 12.25 ms\n';

function fixture(t) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-cli-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: os.tmpdir(), encoding: "utf8", env: { ...CHILD_ENV, OUTPUT_DIR: out, AUTO_APPROVE: "", WIKI_URL: "", MODE: "" },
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

// 실제 CLI와 startWeek을 거치되 외부 저장소와 Notion 수집만 대체한다.
function startWithPartialCollector(f, ...args) {
  const collector = require.resolve("../report-snapshot");
  const preload = f.write("partial-collector.cjs", `
    require(${JSON.stringify(collector)}).collectSnapshot = async () => ({
      snapshot: { status: "partial", failures: ["fixture source unavailable"] },
    });
  `);
  return spawnSync(process.execPath, ["--require", preload, script, "start", ...args], {
    cwd: os.tmpdir(), encoding: "utf8", env: { ...CHILD_ENV, OUTPUT_DIR: f.out },
  });
}

test("start selects the meeting date at Seoul midnight and honors an explicit date", (t) => {
  const f = fixture(t);
  const preload = f.write("meeting-clock.cjs", `
    const RealDate = Date;
    global.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [process.env.TEST_NOW])); }
    };
    require(${JSON.stringify(require.resolve("../report-snapshot"))}).collectSnapshot = async (config) => {
      process.stdout.write(config.env.snapshotPath + "\\n");
      return { snapshot: { status: "partial", failures: ["fixture"] } };
    };
  `);
  for (const [now, args, expected] of [
    ["2026-12-15T23:59:59+09:00", [], "2026-12-16"],
    ["2026-12-16T23:59:59+09:00", [], "2026-12-16"],
    ["2026-12-17T00:00:00+09:00", [], "2026-12-23"],
    ["2026-12-16T15:00:00+09:00", ["2026-12-23"], "2026-12-23"],
  ]) {
    const result = spawnSync(process.execPath, ["--require", preload, script, "start", ...args], {
      cwd: os.tmpdir(), encoding: "utf8",
      env: { ...CHILD_ENV, TZ: "Asia/Seoul", TEST_NOW: now, OUTPUT_DIR: f.out },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /\[WEEKLY_COLLECT_PARTIAL\]/);
    assert.ok(result.stdout.split("\n").includes(path.join(f.out, "weekly", expected, "snapshot.json")), result.stdout);
  }
});

test("start rejects repeated refresh flags before creating weekly output", (t) => {
  const f = fixture(t);
  const result = startWithPartialCollector(f, "--refresh", "2020-01-08", "--refresh");
  assert.equal(result.status, 64, result.stderr);
  assert.match(result.stderr, /--refresh는 한 번만/);
  assert.equal(fs.existsSync(path.join(f.out, "weekly")), false);
});

test("start reports the partial collection cause and retry option on stderr", (t) => {
  const f = fixture(t);
  const result = startWithPartialCollector(f, "2020-01-08");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\[WEEKLY_COLLECT_PARTIAL\]/);
  assert.match(result.stderr, /status: partial/);
  assert.match(result.stderr, /fixture source unavailable/);
  assert.match(result.stderr, /--refresh/);
});

test("start reports an empty collection range when the meeting is too far ahead", (t) => {
  const f = fixture(t);
  const future = new Date();
  future.setUTCDate(future.getUTCDate() + 28);
  const result = startWithPartialCollector(f, future.toISOString().slice(0, 10));
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\[WEEKLY_RANGE_EMPTY\] 수집 구간의 끝\(.+?\)이 시작\(.+?\)보다 앞이다/);
});

test("seed then status shows the week as 이관 and writes INDEX.md", (t) => {
  const f = fixture(t);
  assert.equal(f.run("seed", "2026-12-09", "--final", f.write("final-src.md", FINAL)).status, 0);
  const status = f.run("status");
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /\| 2026-12-09 \| 이관 \| - \| - \| - \| - \| 2 \|/);
  assert.ok(fs.existsSync(path.join(f.out, "weekly", "INDEX.md")));
});

test("direct weekly writers exit before changing artifacts while the output lock is held", (t) => {
  const f = fixture(t);
  const date = "2026-12-09";
  const final = f.write("source.md", FINAL);
  const snapshot = f.write("source.json", "{}");
  assert.equal(f.run("seed", date, "--final", final).status, 0);
  const dir = path.join(f.out, "weekly", date);
  const record = fs.readFileSync(path.join(dir, "record.json"));
  holdFileLock(t, path.join(f.out, ".weekly-draft.lock"));
  for (const args of [["seed", date, "--final", final, "--snapshot", snapshot], ["start", date], ["publish", date], ["auto", date]]) {
    assert.equal(f.run(...args).status, 75, args[0]);
  }
  assert.equal(fs.existsSync(path.join(dir, "snapshot.json")), false);
  assert.equal(fs.readFileSync(path.join(dir, "final.md"), "utf8"), FINAL);
  assert.deepEqual(fs.readFileSync(path.join(dir, "record.json")), record);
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

const HEADER = '#### <span style="color:blue">조현우</span>';
const PAGE = [
  '#### <span style="color:blue">김아무개</span>', "- 다른 팀원 내용", "",
  HEADER, "", "- PIM", "  - 이전 승인 내용", "", "*작성: Codex 2026-12-15 10:00 | 승인: hwjo 2026-12-15 10:00*", "", "---",
  '#### <span style="color:blue">박아무개</span>', "- 보존할 내용", "",
].join("\n");

async function publishFixture(t, presentationCandidates = []) {
  const f = fixture(t);
  const wiki = await startWikiServer(t, PAGE);
  const dir = path.join(f.out, "weekly", "2026-12-16");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "draft.md"), `${HEADER}\n\n- PIM\n  - 새 초안 내용 1.5\n`);
  fs.writeFileSync(path.join(dir, "snapshot.json"), JSON.stringify({ status: "sealed", contentHash: "hash-1", presentationCandidates }));
  const runEnv = (extraEnv, stdin, ...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [script, "publish", "2026-12-16", ...args], {
      cwd: os.tmpdir(),
      env: { ...CHILD_ENV, OUTPUT_DIR: f.out, AUTO_APPROVE: "", WIKI_URL: "", SECTION_HEADER: "", MODE: "",
        REDMINE_BASE_URL: wiki.baseUrl, PROJECT_ID: "p", PAGE_SUFFIX: "weekly", REDMINE_API_KEY: "test-key", ...extraEnv },
    });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    if (typeof stdin === "function") stdin(child);
    else child.stdin.end(stdin);
  });
  const run = (stdin, ...args) => runEnv({}, stdin, ...args);
  // 작성자에게 미리보기를 보여 주고, 그 번호로 게시한다.
  const preview = async (extraEnv = {}) => {
    const shown = await runEnv(extraEnv, "n\n");
    assert.equal(shown.status, 3, shown.stderr);
    return shown.stdout.match(/^미리보기 번호: ([0-9a-f]{12})$/m)[1];
  };
  const approve = async (extraEnv = {}, ...args) => runEnv(extraEnv, "y\n", "--preview", await preview(extraEnv), ...args);
  return { ...f, wiki, dir, run, runEnv, preview, approve };
}

test("publish rejects a provider flag without a value before any wiki request", async (t) => {
  const f = await publishFixture(t);
  const result = await f.run("", "--provider");
  assert.equal(result.status, 64);
  assert.match(result.stderr, /--provider 값이 필요하다/);
  assert.deepEqual(f.wiki.getRequests(), []);
});

test("publish that fails before asking exits 1 with the real error and no false no-input message", async (t) => {
  const f = await publishFixture(t);
  const result = await f.runEnv({ AUTO_APPROVE: "1" }, "");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /WEEKLY_PUBLISH_AUTO_APPROVE/);
  assert.equal((result.stdout + result.stderr).includes("승인 입력을 받지 못해"), false);
  assert.deepEqual(f.wiki.getRequests(), []);
});

test("publish previews repaired formatting and numeric findings before asking and archives the approved section", async (t) => {
  const f = await publishFixture(t);
  const original = `${HEADER}\n\n- PIM\n  - 응답 시간 12.5초\n\n*작성: Claude Code 2026-12-15 10:00 | 승인: 없음*\n\n---\n`;
  const file = path.join(f.dir, "draft.md");
  fs.writeFileSync(file, original);
  const preview = await f.run("n\n");
  assert.equal(preview.status, 3, preview.stderr);
  const displayed = preview.stdout.split("--- updated section ---")[1].split("Apply update?")[0];
  assert.match(displayed, /\*\*검토 필요\(자동\)\*\*[\s\S]*12\.5/);
  assert.doesNotMatch(displayed, /승인: 없음|^---$/m);
  assert.deepEqual(f.wiki.getRequests(), ["GET"]);
  assert.equal(fs.existsSync(path.join(f.dir, "final.md")), false);
  const approved = await f.approve();
  assert.equal(approved.status, 0, approved.stderr);
  const final = fs.readFileSync(path.join(f.dir, "final.md"), "utf8");
  assert.ok(f.wiki.getPutPayload().wiki_page.text.includes(final.trimEnd()));
  assert.match(final, /\*\*검토 필요\(자동\)\*\*[\s\S]*12\.5[\s\S]*\*작성:/);
  assert.equal((final.match(/^---$/gm) || []).length, 1);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("publish uses the sealed snapshot to repair a labeled date in the preview and archived wiki section", async (t) => {
  const f = await publishFixture(t);
  const original = `${HEADER}\n\n- 장비 확인일 12/02\n`;
  const quote = "장비 확인일 2026-12-02";
  const snapshotFile = path.join(f.dir, "snapshot.json");
  const snapshot = JSON.parse(fs.readFileSync(snapshotFile, "utf8"));
  fs.writeFileSync(snapshotFile, JSON.stringify({ ...snapshot, rawContent: quote }));
  fs.writeFileSync(path.join(f.dir, "draft.md"), original);
  fs.writeFileSync(path.join(f.dir, "evidence.md"), [
    "| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |",
    "|---|---|---|---|---|---|",
    `| 3 | 12/02 | snapshot | rawContent 줄 1 | ${quote} | |`,
  ].join("\n"));
  const result = await f.approve();
  assert.equal(result.status, 0, result.stderr);
  const preview = result.stdout.split("--- updated section ---")[1].split("Apply update?")[0];
  const final = fs.readFileSync(path.join(f.dir, "final.md"), "utf8");
  for (const content of [preview, final, f.wiki.getPutPayload().wiki_page.text]) {
    assert.ok(content.includes(quote), content);
    assert.doesNotMatch(content, /확인일 12\/02|검토 필요\(자동\)/);
  }
  assert.equal(fs.readFileSync(path.join(f.dir, "draft.md"), "utf8"), original);
});

test("publish with y on stdin replaces only the author's section, signs it once and archives it", async (t) => {
  const f = await publishFixture(t);
  const result = await f.approve({}, "--provider", "codex");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.wiki.getRequests(), ["GET", "GET", "GET", "PUT", "GET"]);
  const payload = f.wiki.getPutPayload().wiki_page;
  assert.equal(payload.comments, "자동 업데이트 (승인: hwjo)");
  for (const kept of ["- 다른 팀원 내용", "- 보존할 내용", "  - 새 초안 내용 1.5"]) assert.ok(payload.text.includes(kept), kept);
  assert.equal(payload.text.includes("이전 승인 내용"), false);
  assert.equal((payload.text.match(/\*작성:/g) || []).length, 1);
  assert.match(payload.text, /\*작성: Codex \d{4}-\d{2}-\d{2} \d{2}:\d{2} \| 승인: hwjo \d{4}-\d{2}-\d{2} \d{2}:\d{2}\*/);
  assert.match(fs.readFileSync(path.join(f.dir, "final.md"), "utf8"), /\| 승인: hwjo /);
  const record = JSON.parse(fs.readFileSync(path.join(f.dir, "record.json"), "utf8"));
  assert.deepEqual([record.status, record.wikiVersion, record.provider], ["published", 2, "codex"]);
});

test("a y that does not name the preview shown to the author publishes nothing", async (t) => {
  const f = await publishFixture(t);
  for (const args of [[], ["--preview", "0123456789ab"]]) {
    const result = await f.run("y\n", ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[WEEKLY_PREVIEW_STALE\]/);
  }
  assert.deepEqual([f.wiki.getRequests(), f.wiki.getPutPayload()], [["GET", "GET"], null]);
  assert.equal(fs.existsSync(path.join(f.dir, "final.md")), false);
});

test("--preview belongs to an approved publish, so --unreviewed refuses it", async (t) => {
  const f = await publishFixture(t);
  f.wiki.setPage({ text: EMPTY_PAGE, version: 1 });
  const result = await f.run("", "--unreviewed", "--preview", "0123456789ab");
  assert.equal(result.status, 64, result.stdout);
  assert.match(result.stderr, /--preview/);
  assert.deepEqual(f.wiki.getRequests(), []);
});

test("a preview no longer counts once the wiki section, the draft, the range or the notes changed", async (t) => {
  const range = (end) => ({ startInclusive: "2026-12-08T21:00:00.000Z", endExclusive: end });
  const snapshot = (extra) => JSON.stringify({ status: "sealed", contentHash: "hash-1", presentationCandidates: [], ...extra });
  const changes = {
    wiki: (f) => f.wiki.setPage({ text: PAGE.replace("이전 승인 내용", "작성자가 위키에서 고친 내용"), version: 2 }),
    draft: (f) => fs.appendFileSync(path.join(f.dir, "draft.md"), "  - 나중에 더한 줄\n"),
    range: (f) => fs.writeFileSync(path.join(f.dir, "snapshot.json"), snapshot({ range: range("2026-12-15T09:00:00.000Z") })),
    notes: (f) => fs.writeFileSync(path.join(f.dir, "snapshot.json"),
      snapshot({ range: range("2026-12-15T06:00:00.000Z"), presentationCandidates: [{ pageId: "tag", tagged: true, title: "태그 예시" }] })),
  };
  for (const [name, change] of Object.entries(changes)) {
    const f = await publishFixture(t);
    fs.writeFileSync(path.join(f.dir, "snapshot.json"), snapshot({ range: range("2026-12-15T06:00:00.000Z") }));
    const id = await f.preview();
    change(f);
    const result = await f.run("y\n", "--preview", id);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, /\[WEEKLY_PREVIEW_STALE\]/, name);
    assert.equal(f.wiki.getPutPayload(), null, name);
  }
  // 다른 팀원이 자기 섹션을 고친 것은 막지 않고 그대로 둔다.
  const f = await publishFixture(t);
  const id = await f.preview();
  f.wiki.setPage({ text: PAGE.replace("보존할 내용", "팀원이 고친 내용"), version: 2 });
  const result = await f.run("y\n", "--preview", id);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(f.wiki.getPutPayload().wiki_page.text.includes("팀원이 고친 내용"));
});

const TAGGED = [{ pageId: "tag", tagged: true, title: "태그 예시" }];
for (const [name, notes, before, after, code] of [
  ["edited, no notes", [], "이전 승인 내용", "질문이 떠 있는 동안 고친 내용", "PUBLISH_SECTION_CHANGED"],
  ["edited, one note", TAGGED, "이전 승인 내용", "질문이 떠 있는 동안 고친 내용", "PUBLISH_SECTION_CHANGED"],
  ["renamed, one note", TAGGED, HEADER, HEADER.replace("조현우", "이름 바꿈"), "PUBLISH_SECTION_MISSING"],
]) test(`a section changed while the question is open is kept, and no note is registered (${name})`, async (t) => {
  const f = await publishFixture(t, notes);
  const capture = path.join(f.out, "registered");
  const stub = f.write("note-publisher.cjs", `
    require(${JSON.stringify(require.resolve("../notion-issue-publisher"))}).publishNotes = async () => {
      require("node:fs").writeFileSync(${JSON.stringify(capture)}, "");
      return [{ id: 1, title: "태그 예시", reused: false }];
    };`);
  const env = { PRESENTATION_NOTE_MODE: "tagged", NOTION_API_KEY: "fixture", NODE_OPTIONS: `--require "${stub}"` };
  const id = await f.preview(env);
  const edited = PAGE.replace(before, after);
  const result = await f.runEnv(env, (child) => {
    child.stdout.on("data", (chunk) => {
      if (!String(chunk).includes("Apply update?")) return;
      f.wiki.setPage({ text: edited, version: 2 });
      child.stdin.end("y\n");
    });
  }, "--preview", id);
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stderr.includes(`[${code}]`), result.stderr);
  assert.equal(f.wiki.getPutPayload(), null);
  assert.equal(fs.existsSync(capture), false);
});

test("publish with no input exits 3, sends no PUT and says it did not publish", async (t) => {
  const f = await publishFixture(t);
  const result = await f.run("");
  assert.equal(result.status, 3);
  assert.match(result.stderr, /승인 입력을 받지 못해 게시하지 않았다[\s\S]*--preview <번호>/);
  assert.deepEqual(f.wiki.getRequests(), ["GET"]);
  assert.equal(f.wiki.getPutPayload(), null);
  assert.equal(fs.existsSync(path.join(f.dir, "final.md")), false);
});

for (const [mode, titles] of [
  ["tagged", ["태그 예시"]], ["suggest", ["태그 예시"]],
  ["auto", ["태그 예시", "자동 예시"]], ["off", []],
]) {
  test(`publish preview lists selected notes before approval in ${mode} mode`, async (t) => {
    const f = await publishFixture(t, [
      { pageId: "tag", tagged: true, title: "태그 예시" },
      { pageId: "tag", candidate: true, title: "중복 예시" },
      { pageId: "auto", candidate: true, title: "자동 예시" },
      { pageId: "other", title: "제외 예시" },
    ]);
    const result = await f.runEnv({ PRESENTATION_NOTE_MODE: mode, NOTION_API_KEY: "" }, "n\n");
    assert.equal(result.status, 3, result.stderr);
    const preview = [`발표노트 등록 대상 (${mode}): ${titles.length}건`,
      ...titles.map(title => `- ${title}`), "Apply update?"].join("\n");
    assert.ok(result.stdout.includes(preview), result.stdout);
    assert.deepEqual(f.wiki.getRequests(), ["GET"]);
    assert.equal(fs.existsSync(path.join(f.dir, "record.json")), false);

    // Exercise approval with the issue publisher replaced at the network boundary.
    const capture = path.join(f.out, "published-titles.json");
    const stub = f.write("note-publisher.cjs", `
      const publisher = require(${JSON.stringify(require.resolve("../notion-issue-publisher"))});
      publisher.publishNotes = async (_env, notes) => {
        require("node:fs").writeFileSync(${JSON.stringify(capture)}, JSON.stringify(notes.map(n => n.title)));
        return notes.map((note, i) => ({ id: i + 1, title: note.title, reused: true }));
      };
      publisher.queryCompletedNotes = async () => [];
      publisher.closePresentedNotes = async () => [];
    `);
    const approved = await f.approve({ PRESENTATION_NOTE_MODE: mode, NOTION_API_KEY: "fixture",
      NODE_OPTIONS: `--require "${stub}"` });
    assert.equal(approved.status, 0, approved.stderr);
    assert.ok(approved.stdout.includes(preview), approved.stdout);
    if (titles.length) assert.deepEqual(JSON.parse(fs.readFileSync(capture, "utf8")), titles);
    else assert.equal(fs.existsSync(capture), false);
  });
}

test("note preview renders controls as visible text in titles and fallback page IDs", async (t) => {
  const f = await publishFixture(t, [
    { pageId: "first", tagged: true, title: "한글\u001b 예시\u0085" },
    { pageId: "page\u202e-id", tagged: true, title: " " },
  ]);
  const result = await f.runEnv({ PRESENTATION_NOTE_MODE: "tagged", NOTION_API_KEY: "" }, "n\n");
  assert.equal(result.status, 3, result.stderr);
  assert.ok(result.stdout.includes("- 한글\\u001b 예시\\u0085\n- page\\u202e-id\nApply update?"));
  assert.doesNotMatch(result.stdout, /[\u001b\u0085\u202e]/u);
  assert.deepEqual(f.wiki.getRequests(), ["GET"]);
});

test("publish with n exits 3 and sends no PUT", async (t) => {
  const f = await publishFixture(t);
  const result = await f.run("n\n");
  assert.equal(result.status, 3);
  assert.match(result.stderr, /게시하지 않았다/);
  assert.deepEqual(f.wiki.getRequests(), ["GET"]);
  assert.equal(fs.existsSync(path.join(f.dir, "record.json")), false);
});

test("publish moves an unsupported open status to a review note before approval", async (t) => {
  const f = await publishFixture(t);
  fs.writeFileSync(path.join(f.dir, "draft.md"), `${HEADER}\n\n- PIM\n  - 샘플 도구 고정 버그 미해결\n`);
  const result = await f.approve();
  assert.equal(result.status, 0, result.stderr);
  const final = fs.readFileSync(path.join(f.dir, "final.md"), "utf8");
  assert.doesNotMatch(final.split("**검토 필요(자동)**")[0], /버그 미해결/);
  assert.match(final, /\*\*검토 필요\(자동\)\*\*/);
  assert.deepEqual(f.wiki.getRequests(), ["GET", "GET", "GET", "PUT", "GET"]);
});

for (const target of ["final.md", "INDEX.md"]) {
  test(`publish reports the wiki version when local ${target} cannot be saved`, async (t) => {
    const f = await publishFixture(t);
    const index = target === "INDEX.md";
    fs.mkdirSync(path.join(index ? path.dirname(f.dir) : f.dir, target));
    const result = await f.approve({ PRESENTATION_NOTE_MODE: "off" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[WEEKLY_PUBLISH_ARCHIVE_FAILED\]/);
    assert.ok(result.stderr.includes("위키 버전 2"));
    assert.ok(result.stderr.includes(target));
    assert.deepEqual(f.wiki.getRequests(), ["GET", "GET", "GET", "PUT", "GET"]);
    assert.equal(fs.existsSync(path.join(f.dir, "record.json")), index);
  });
}

test("seed adds a later snapshot without replacing existing files or rewriting the record", t => {
  const f = fixture(t);
  const dir = path.join(f.out, "weekly", "2026-12-09");
  const args = ["seed", "2026-12-09", "--final", f.write("source.md", FINAL)];
  assert.equal(f.run(...args).status, 0);
  const record = fs.readFileSync(path.join(dir, "record.json"), "utf8");
  const snapshot = f.write("source.json", '{"first":true}');
  const added = f.run(...args, "--snapshot", snapshot);
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /스냅샷/);
  f.write("source.json", '{"second":true}');
  assert.equal(f.run(...args, "--snapshot", snapshot).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, "snapshot.json"), "utf8"), '{"first":true}');
  assert.equal(fs.readFileSync(path.join(dir, "record.json"), "utf8"), record);
  assert.equal(fs.readFileSync(path.join(dir, "final.md"), "utf8"), FINAL);
});

test("seed can retry a failed record write and rebuild the index", t => {
  const f = fixture(t);
  const dir = path.join(f.out, "weekly", "2026-12-09");
  const args = ["seed", "2026-12-09", "--final", f.write("source.md", FINAL)];
  fs.mkdirSync(dir, { recursive: true });
  // Fail the record write once in the child after the final has been stored.
  const stub = f.write("fail-record.cjs", `
    const fs = require("node:fs");
    const rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (dst.endsWith("/record.json")) throw new Error("fixture record failure");
      return rename(src, dst);
    };
  `);
  const first = spawnSync(process.execPath, ["--require", stub, script, ...args], {
    cwd: os.tmpdir(), env: { ...CHILD_ENV, OUTPUT_DIR: f.out }, encoding: "utf8",
  });
  assert.equal(first.status, 1);
  assert.match(first.stderr, /fixture record failure/);
  assert.equal(fs.readFileSync(path.join(dir, "final.md"), "utf8"), FINAL);
  const retry = f.run(...args);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "record.json"))).status, "seeded");
  assert.match(fs.readFileSync(path.join(dir, "..", "INDEX.md"), "utf8"), /2026-12-09 \| 이관/);
});

const EMPTY_PAGE = [
  '#### <span style="color:blue">김아무개</span>', "- 다른 팀원 내용", "",
  HEADER, "", "", "---",
  '#### <span style="color:blue">박아무개</span>', "- 보존할 내용", "",
].join("\n");

test("publish --unreviewed fills the empty section without input, and a later y replaces it as approved", async (t) => {
  const f = await publishFixture(t, [{ pageId: "auto", candidate: true, title: "자동 예시" }]);
  f.wiki.setPage({ text: EMPTY_PAGE, version: 1 });
  const first = await f.run("", "--unreviewed", "--provider", "codex");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /게시했다\(승인: 없음\): 위키 버전 2/);
  assert.match(first.stdout, /발표노트 등록 대상 \(tagged\): 0건/);
  assert.equal(first.stdout.includes("Apply update?"), false);
  const text = f.wiki.getPutPayload().wiki_page.text;
  for (const kept of ["- 다른 팀원 내용", "- 보존할 내용", "  - 새 초안 내용 1.5"]) assert.ok(text.includes(kept), kept);
  assert.match(text, /\*작성: Codex .+ \| 승인: 없음\*/);
  assert.match(fs.readFileSync(path.join(f.dir, "final.md"), "utf8"), /\| 승인: 없음\*/);
  const again = await f.run("", "--unreviewed");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /PUBLISH_SECTION_NOT_EMPTY/);
  const approved = await f.approve();
  assert.equal(approved.status, 0, approved.stderr);
  assert.match(f.wiki.getPutPayload().wiki_page.text, /\| 승인: hwjo /);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, "record.json"), "utf8")).approved, true);
});

test("publish --unreviewed leaves a written section alone", async (t) => {
  const f = await publishFixture(t);
  f.wiki.setPage({ text: EMPTY_PAGE.replace(`${HEADER}\n`, `${HEADER}\n- 직접 쓴 내용\n`), version: 1 });
  const result = await f.run("", "--unreviewed");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PUBLISH_SECTION_NOT_EMPTY/);
  assert.deepEqual([f.wiki.getRequests(), f.wiki.getPutPayload()], [["GET"], null]);
  assert.equal(fs.existsSync(path.join(f.dir, "final.md")), false);
});

test("publish rejects a value or a repeat for --unreviewed before any wiki request", async (t) => {
  const f = await publishFixture(t);
  for (const args of [["--unreviewed", "yes"], ["--unreviewed", "--unreviewed"], ["--provider", "--unreviewed"]]) {
    assert.equal((await f.run("", ...args)).status, 64, args.join(" "));
  }
  assert.deepEqual(f.wiki.getRequests(), []);
});

test("start passes the skipped meeting to the collector and rejects a malformed option", (t) => {
  const f = fixture(t);
  const preload = f.write("range-collector.cjs", `
    require(${JSON.stringify(require.resolve("../report-snapshot"))}).collectSnapshot = async (config, date, options) => {
      process.stdout.write("range " + options.deps.dateRange().startInclusive + "\\n");
      return { snapshot: { status: "partial", failures: ["fixture"] } };
    };
  `);
  const start = (...args) => spawnSync(process.execPath, ["--require", preload, script, "start", ...args], {
    cwd: os.tmpdir(), encoding: "utf8", env: { ...CHILD_ENV, OUTPUT_DIR: f.out },
  });
  assert.match(start("2020-01-08", "--from-meeting", "2020-01-01").stdout, /range 2019-12-24T21:00:00\.000Z/);
  assert.match(start("2020-01-15").stdout, /range 2020-01-07T21:00:00\.000Z/);
  const late = start("2020-01-08", "--from-meeting", "2020-01-15");
  assert.equal(late.status, 1);
  assert.match(late.stderr, /\[WEEKLY_FROM_MEETING_INVALID\]/);
  for (const args of [["2020-01-08", "--from-meeting"], ["--from-meeting", "2020-01-01", "2020-01-08"], ["2020-01-08", "--from-meeting", "작년"]]) {
    const result = start(...args);
    assert.equal(result.status, 64, args.join(" "));
    assert.equal(result.stdout.includes("range "), false);
  }
});

test("auto leaves a posted week alone, defaults to the next meeting and rejects malformed arguments", (t) => {
  const f = fixture(t);
  const date = "2026-12-09";
  assert.equal(f.run("seed", date, "--final", f.write("source.md", FINAL)).status, 0);
  const recordPath = path.join(f.out, "weekly", date, "record.json");
  fs.writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(recordPath, "utf8")), status: "published" }));
  const result = f.run("auto", date);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /2026-12-09 자동 초안: already_published/);
  assert.equal(fs.existsSync(path.join(f.out, "weekly", date, "auto")), false);
  for (const args of [["auto", date, date], ["auto", "--no-publish", "--no-publish"], ["auto", "--unreviewed"], ["auto", "2026-13-01"]]) {
    assert.equal(f.run(...args).status, 64, args.join(" "));
  }
});

test("auto posts unless --no-publish is given", (t) => {
  const f = fixture(t);
  const preload = f.write("auto-stub.cjs", `
    require(${JSON.stringify(require.resolve("../weekly-draft-auto"))}).autoDraft = async (config, date, options) => ({ status: date + " publish=" + options.publish });
  `);
  const run = (...args) => spawnSync(process.execPath, ["--require", preload, script, "auto", ...args], {
    cwd: os.tmpdir(), encoding: "utf8", env: { ...CHILD_ENV, OUTPUT_DIR: f.out },
  }).stdout;
  assert.match(run("2026-12-09"), /2026-12-09 publish=true/);
  assert.match(run("2026-12-09", "--no-publish"), /2026-12-09 publish=false/);
});

test("score and eval-prepare say when the stored final was never approved", (t) => {
  const f = fixture(t);
  f.run("seed", "2026-12-09", "--final", f.write("final-src.md", FINAL), "--snapshot", f.write("snap.json", "{}"));
  const candidate = f.write("candidate.md", CANDIDATE);
  const both = () => [f.run("score", "2026-12-09", "--candidate", candidate), f.run("eval-prepare", "2026-12-09")];
  for (const result of both()) assert.equal(result.stderr.includes("승인 전"), false, result.stderr);
  const record = path.join(f.out, "weekly", "2026-12-09", "record.json");
  fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, "utf8")), status: "published", approved: false }));
  fs.rmSync(path.join(f.out, "weekly", "_eval"), { recursive: true });
  for (const result of both()) {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /2026-12-09 최종본은 승인 전/);
  }
});

test("link lists the documents of the week, puts the picked one into the draft and refuses incomplete requests", (t) => {
  const f = fixture(t);
  const home = path.join(f.out, "home");
  const link = (...args) => spawnSync(process.execPath, [script, "link", "2026-12-16", ...args], { cwd: os.tmpdir(), encoding: "utf8", env: { ...CHILD_ENV, HOME: home, OUTPUT_DIR: f.out, MODE: "" } });
  assert.equal(link().status, 1);
  const dir = path.join(f.out, "weekly", "2026-12-16");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "snapshot.json"), JSON.stringify({ range: { startInclusive: "2026-12-08T21:00:00.000Z" } }));
  fs.writeFileSync(path.join(dir, "draft.md"), "- PIM\n  - 도구 배포\n");
  fs.mkdirSync(path.join(home, ".claude", "projects", "p"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "projects", "p", "a.jsonl"), [
    { type: "assistant", timestamp: "2026-12-10T01:00:00Z", cwd: "/work/manual", message: { content: [{ type: "tool_use", id: "t1", name: "Artifact", input: {} }] } },
    { type: "user", timestamp: "2026-12-10T01:00:05Z", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: 'Published x at https://claude.ai/artifact/AAAA1111BBBB "title":"설정 안내"' }] } },
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  const listed = link();
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /문서 1\. 설정 안내/);
  for (const args of [["1"], ["1", "--under"], ["1", "--under", "둘"], ["1", "2", "--under", "2"], ["--under", "2"], ["--shared"]]) assert.equal(link(...args).status, 64, args.join(" "));
  const picked = link("1", "--shared", "--under", "2");
  assert.equal(picked.status, 0, picked.stderr);
  assert.match(picked.stdout, /도구 배포\n {4}- 자료: \[설정 안내\]/);
  assert.equal(fs.readFileSync(path.join(dir, "draft.md"), "utf8"), "- PIM\n  - 도구 배포\n    - 자료: [설정 안내](https://claude.ai/artifact/AAAA1111BBBB)\n");
});

test("score does not count document links", (t) => {
  const f = fixture(t);
  const source = f.write("source.md", FINAL);
  assert.equal(f.run("seed", "2026-12-09", "--final", source).status, 0);
  const candidate = f.write("candidate.md", CANDIDATE);
  const plain = f.run("score", "2026-12-09", "--candidate", candidate);
  const final = path.join(f.out, "weekly", "2026-12-09", "final.md");
  for (const file of [final, candidate]) fs.appendFileSync(file, `    - 자료: [${path.basename(file)} 3.75](https://files.example.invalid/a/2026)\n`);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(f.run("score", "2026-12-09", "--candidate", candidate).stdout, plain.stdout);
});
