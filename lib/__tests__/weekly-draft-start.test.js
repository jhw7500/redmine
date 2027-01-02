const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { startWeek, formatStartGuide } = require("../weekly-draft-start");
const { gitRepo } = require("./helpers/git-repo");

function setup(t, snapshots) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-start-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const calls = [];
  const collect = async (config, date, options) => {
    calls.push({ config, date, options });
    const snapshot = snapshots[calls.length - 1];
    fs.mkdirSync(path.dirname(options.snapshotPath), { recursive: true });
    fs.writeFileSync(options.snapshotPath, JSON.stringify(snapshot));
    return { snapshot, snapshotPath: options.snapshotPath, reused: false };
  };
  const config = { env: { outputDir: out, reportDepth: 2, snapshotPath: "" } };
  return { out, calls, collect, config };
}
const sealed = (rawContent, collectedAt) => ({ status: "sealed", failures: [], collectedAt, rawContent });
const tuesday = () => new Date("2026-12-15T05:02:00.000Z");   // 화요일 14:02 KST

test("startWeek collects into the week folder at depth 3 with a range that ends now", async (t) => {
  const s = setup(t, [sealed("A\nB", "2026-12-15T05:02:10.000Z")]);
  const result = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  const dir = path.join(s.out, "weekly", "2026-12-16");
  assert.equal(result.dir, dir);
  assert.equal(result.snapshotPath, path.join(dir, "snapshot.json"));
  assert.equal(result.range.start.toISOString(), "2026-12-08T21:00:00.000Z");
  assert.equal(result.range.end.toISOString(), "2026-12-15T05:01:59.999Z");
  const call = s.calls[0];
  assert.equal(call.config.env.reportDepth, 3);
  assert.equal(call.config.env.outputDir, dir);
  assert.equal(call.config.env.snapshotPath, path.join(dir, "snapshot.json"));
  assert.equal(call.options.snapshotPath, path.join(dir, "snapshot.json"));
  assert.equal(call.options.deps.dateRange().end.toISOString(), "2026-12-15T05:01:59.999Z");
  assert.equal(s.config.env.reportDepth, 2);
  const record = store.readRecord(s.out, "2026-12-16");
  assert.equal(record.status, "draft");
  assert.equal(record.collectedAt, "2026-12-15T05:02:10.000Z");
  assert.deepEqual(record.snapshotRange, { start: "2026-12-08T21:00:00.000Z", end: "2026-12-15T05:01:59.999Z" });
  assert.match(fs.readFileSync(path.join(s.out, "weekly", "INDEX.md"), "utf8"), /\| 2026-12-16 \| 초안 \| 2026-12-15 14:02 \|/);
});

test("startWeek refuses to reuse an existing snapshot without refresh", async (t) => {
  const s = setup(t, [sealed("A", "2026-12-15T05:02:10.000Z")]);
  await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  await assert.rejects(startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect }), { code: "WEEKLY_SNAPSHOT_EXISTS" });
  assert.equal(s.calls.length, 1);
});

test("refresh keeps the old snapshot under a dated name and lists only new source lines", async (t) => {
  const s = setup(t, [sealed("A\nB", "2026-12-15T05:02:10.000Z"), sealed("A\nB\n\nC", "2026-12-15T08:00:00.000Z")]);
  await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  const result = await startWeek(s.config, "2026-12-16", { now: () => new Date("2026-12-15T08:00:00.000Z"), collect: s.collect, refresh: true });
  const dir = path.join(s.out, "weekly", "2026-12-16");
  assert.ok(fs.existsSync(path.join(dir, "snapshot.20261215-140210.json")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "snapshot.json"), "utf8")).rawContent, "A\nB\n\nC");
  assert.equal(result.newSincePath, path.join(dir, "new-since-last.md"));
  const lines = fs.readFileSync(result.newSincePath, "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
  assert.deepEqual(lines, ["C"]);
});

test("a first collection that was cut short leaves no list of new lines to mistake for all of them", async (t) => {
  const partial = { status: "partial", failures: ["notion: timeout"], collectedAt: "2026-12-15T05:02:10.000Z", rawContent: "A" };
  const s = setup(t, [partial, sealed("A\nB", "2026-12-15T08:00:00.000Z"), sealed("A\nB\nC", "2026-12-15T09:00:00.000Z")]);
  await assert.rejects(startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect }), { code: "WEEKLY_COLLECT_PARTIAL" });
  const file = path.join(s.out, "weekly", "2026-12-16", "new-since-last.md");
  fs.writeFileSync(file, "이전 목록");
  const again = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, refresh: true });
  assert.equal(again.newSincePath, null);
  assert.equal(fs.existsSync(file), false);
  const third = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, refresh: true });
  assert.equal(third.newSincePath, file);
  assert.match(fs.readFileSync(file, "utf8"), /\nC\n/);
});

test("collecting a migrated week again keeps it marked as migrated", async (t) => {
  const s = setup(t, [sealed("A", "2026-12-15T05:02:10.000Z")]);
  store.updateRecord(s.out, "2026-12-16", { status: "seeded" });
  await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  assert.equal(store.readRecord(s.out, "2026-12-16").status, "seeded");
  assert.match(fs.readFileSync(path.join(s.out, "weekly", "INDEX.md"), "utf8"), /\| 2026-12-16 \| 이관 \|/);
});

test("repositories whose pull requests could not be read are named", async (t) => {
  const evidence = (errors) => ({ ...sealed("A", "2026-12-15T05:02:10.000Z"), sources: { git: { changeEvidence: { errors } } } });
  const error = (repository, stage) => ({ repository, stage, message: "HTTP 502" });
  const s = setup(t, [
    evidence([error("o/a", "pull-list"), error("o/b", "linked-issue"), error("o/c", "pull-evidence"), error("o/a", "pull-commits")]),
    // 커밋 목록만 잘린 PR은 수집된 것이다.
    evidence([error("o/b", "linked-issue"), { ...error("o/d", "pull-commits"), message: "GitHub PR #7 commit listing reached GitHub's 250-commit response limit" }]),
  ]);
  const warned = t.mock.method(console, "warn", () => {});
  assert.deepEqual((await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect })).unreadPulls, ["o/a: HTTP 502", "o/c: HTTP 502"]);
  assert.equal(warned.mock.callCount(), 1);
  assert.match(warned.mock.calls[0].arguments[0], /--refresh[\s\S]*o\/a: HTTP 502\no\/c: HTTP 502$/);
  assert.deepEqual((await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, refresh: true })).unreadPulls, []);
  assert.equal(warned.mock.callCount(), 1);
});

test("repositories outside the collection list are named and do not change what is collected", async (t) => {
  const s = setup(t, [sealed("A", "2026-12-15T05:02:10.000Z"), sealed("A", "2026-12-15T05:02:10.000Z")]);
  const root = path.join(s.out, "projects");
  const camera = gitRepo(path.join(root, "camera"), "https://github.com/acme/camera.git", "2026-12-10T09:00:00+09:00");
  gitRepo(path.join(root, "new-tool"), "https://github.com/acme/new-tool.git", "2026-12-10T09:00:00+09:00");
  // 이번 구간이 끝난 뒤의 커밋은 다음 보고서의 것이다.
  gitRepo(path.join(root, "later"), "https://github.com/acme/later.git", "2026-12-15T15:00:00+09:00");
  fs.mkdirSync(path.join(root, "broken"));
  fs.writeFileSync(path.join(root, "broken/.git"), "gitdir: /nonexistent\n");
  s.config.repos = { camera: { path: camera } };
  s.config.env.githubOwner = "acme";
  const warned = t.mock.method(console, "warn", () => {});
  assert.deepEqual((await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect })).uncollected, ["new-tool: 커밋 1건", "broken: git이 읽지 못해 커밋이 있는지 모름"]);
  assert.equal(warned.mock.callCount(), 1);
  assert.match(warned.mock.calls[0].arguments[0], /repo-config\.json[\s\S]*UNCOLLECTED_REPOS_IGNORE[\s\S]*new-tool: 커밋 1건\nbroken: git이 읽지 못해/);
  assert.deepEqual(Object.keys(s.calls[0].config.repos), ["camera"]);
  s.config.env.uncollectedReposIgnore = ["new-tool", "broken"];
  assert.deepEqual((await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, refresh: true })).uncollected, []);
  assert.equal(warned.mock.callCount(), 1);
});

test("a collection that read no pull request at all says so", async (t) => {
  const s = setup(t, [{ ...sealed("A", "2026-12-15T05:02:10.000Z"), sources: { git: { changeEvidence: { status: "skipped", errors: [] } } } }]);
  const warned = t.mock.method(console, "warn", () => {});
  const { unreadPulls } = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  assert.deepEqual(unreadPulls, ["모든 저장소: PR을 하나도 읽지 않았다(GITHUB_TOKEN 확인)"]);
  assert.equal(warned.mock.callCount(), 1);
});

test("a partial snapshot is an error and the week is not marked collected", async (t) => {
  const s = setup(t, [{ status: "partial", failures: ["notion: NOTION_API_KEY not set"], collectedAt: "x", rawContent: "" }]);
  await assert.rejects(startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect }),
    (error) => error.code === "WEEKLY_COLLECT_PARTIAL" && /NOTION_API_KEY not set/.test(error.message));
  assert.equal(store.readRecord(s.out, "2026-12-16"), null);
});

test("the first week's start guide shows a single notice that no previous final exists", (t) => {
  const { out } = setup(t, []);
  const guide = formatStartGuide(out, "2026-12-16");
  const previousFinalLines = guide.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("지난 최종본:"));
  assert.deepEqual(previousFinalLines, ["지난 최종본: 아직 없다"]);
});

test("the start guide lists up to five earlier finals newest first and labels the latest", (t) => {
  const { out } = setup(t, []);
  const dates = ["2026-10-28", "2026-11-04", "2026-11-11", "2026-11-18", "2026-11-25", "2026-12-02", "2026-12-09", "2026-12-16"];
  for (const date of dates) {
    fs.mkdirSync(store.weekDir(out, date), { recursive: true });
    fs.writeFileSync(store.weekFile(out, date, "final"), "F");
  }
  const guide = formatStartGuide(out, "2026-12-09");
  const lines = guide.split("\n").filter(line => line.endsWith("final.md")).map(line => line.trim());
  const expected = ["2026-12-02", "2026-11-25", "2026-11-18", "2026-11-11", "2026-11-04"];
  assert.deepEqual(lines, expected.map((date, index) =>
    `${index === 0 ? "지난 최종본" : "이전 최종본"}: ${store.weekFile(out, date, "final")}`));
});

test("after the meeting cutoff the range ends at the cutoff, and the guide names what to read and write", async (t) => {
  const s = setup(t, [sealed("A", "2026-12-16T01:00:05.000Z")]);
  fs.mkdirSync(store.weekDir(s.out, "2026-12-09"), { recursive: true });
  fs.writeFileSync(store.weekFile(s.out, "2026-12-09", "final"), "F");
  const result = await startWeek(s.config, "2026-12-16", { now: () => new Date("2026-12-16T01:00:00.000Z"), collect: s.collect });
  assert.equal(result.range.end.toISOString(), "2026-12-15T20:59:59.999Z");
  const guide = formatStartGuide(s.out, "2026-12-16");
  for (const piece of [path.join(s.out, "weekly", "2026-12-16", "snapshot.json"), path.join(s.out, "weekly", "2026-12-09", "final.md"),
    "docs/weekly-report-writing-guide.md", path.join(s.out, "weekly", "guide-examples.md"),
    "draft.md, evidence.md, questions.md, sources-opened.md", "node scripts/weekly-draft.js check 2026-12-16"]) assert.ok(guide.includes(piece), piece);
});

const FIRST_AT = "2026-12-15T05:02:10.000Z";
const refreshNow = () => new Date("2026-12-15T08:00:00.000Z");
const failedRefreshName = "snapshot-refresh-failed.json";

test("a partial refresh keeps the sealed snapshot and the record untouched", async (t) => {
  const partial = { status: "partial", failures: ["notion: NOTION_API_KEY not set"], collectedAt: "2026-12-15T08:00:00.000Z", rawContent: "A\nZ" };
  const s = setup(t, [sealed("A\nB", FIRST_AT), partial]);
  await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  const dir = path.join(s.out, "weekly", "2026-12-16");
  const before = fs.readFileSync(path.join(dir, "snapshot.json"));
  const recordBefore = store.readRecord(s.out, "2026-12-16");
  await assert.rejects(startWeek(s.config, "2026-12-16", { now: refreshNow, collect: s.collect, refresh: true }),
    (error) => error.code === "WEEKLY_COLLECT_PARTIAL" && /NOTION_API_KEY not set/.test(error.message));
  assert.ok(before.equals(fs.readFileSync(path.join(dir, "snapshot.json"))));
  assert.equal(store.readRecord(s.out, "2026-12-16").collectedAt, recordBefore.collectedAt);
  assert.equal(store.readRecord(s.out, "2026-12-16").collectedAt, FIRST_AT);
  assert.ok(!fs.existsSync(path.join(dir, "snapshot.20261215-140210.json")));
  assert.ok(!fs.existsSync(path.join(dir, "new-since-last.md")));
  assert.notEqual(s.calls[1].options.snapshotPath, path.join(dir, "snapshot.json"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, failedRefreshName), "utf8")).rawContent, "A\nZ");
});

test("a refresh whose collect throws keeps the sealed snapshot", async (t) => {
  const s = setup(t, [sealed("A\nB", FIRST_AT)]);
  await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  const dir = path.join(s.out, "weekly", "2026-12-16");
  const before = fs.readFileSync(path.join(dir, "snapshot.json"));
  const boom = async () => { throw Object.assign(new Error("collect exploded"), { code: "BOOM" }); };
  await assert.rejects(startWeek(s.config, "2026-12-16", { now: refreshNow, collect: boom, refresh: true }), { code: "BOOM" });
  assert.ok(before.equals(fs.readFileSync(path.join(dir, "snapshot.json"))));
  assert.ok(!fs.existsSync(path.join(dir, "snapshot.20261215-140210.json")));
  assert.ok(!fs.existsSync(path.join(dir, "new-since-last.md")));
  assert.equal(store.readRecord(s.out, "2026-12-16").collectedAt, FIRST_AT);
});

test("refresh preserves each previous snapshot collected in the same second", async (t) => {
  const s = setup(t, ["A", "B", "C"].map(text => sealed(text, FIRST_AT)));
  const opts = { now: tuesday, collect: s.collect };
  const { dir, snapshotPath } = await startWeek(s.config, "2026-12-16", opts);
  await startWeek(s.config, "2026-12-16", { ...opts, refresh: true });
  await startWeek(s.config, "2026-12-16", { ...opts, refresh: true });
  const archives = fs.readdirSync(dir).filter(name => name.startsWith("snapshot."));
  assert.deepEqual(archives.filter(name => path.join(dir, name) !== snapshotPath)
    .map(name => JSON.parse(fs.readFileSync(path.join(dir, name))).rawContent).sort(), ["A", "B"]);
  assert.equal(JSON.parse(fs.readFileSync(snapshotPath)).rawContent, "C");
});

test("refresh leaves the current snapshot readable when installing the new file fails", async (t) => {
  const s = setup(t, [sealed("A", FIRST_AT), sealed("B", FIRST_AT)]);
  const { snapshotPath } = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  const before = fs.readFileSync(snapshotPath);
  const collect = async (...args) => {
    const result = await s.collect(...args);
    fs.unlinkSync(result.snapshotPath);
    return result;
  };
  await assert.rejects(startWeek(s.config, "2026-12-16", { now: refreshNow, collect, refresh: true }),
    { code: "ENOENT" });
  assert.deepEqual(fs.readFileSync(snapshotPath), before);
});

// 실제 수집처럼 스냅샷에 수집 구간을 적는다.
function setupWithRange(t, statuses) {
  const s = setup(t, statuses.map((status, index) => ({ ...sealed(`줄 ${index}`, FIRST_AT), status })));
  const collect = (config, date, options) => {
    const { start } = options.deps.dateRange();
    return s.collect(config, date, options).then((result) => {
      result.snapshot.range = { startInclusive: start.toISOString() };
      fs.writeFileSync(options.snapshotPath, JSON.stringify(result.snapshot));
      return result;
    });
  };
  return { ...s, collect };
}
const putFinal = (out, date, record) => {
  fs.mkdirSync(store.weekDir(out, date), { recursive: true });
  fs.writeFileSync(store.weekFile(out, date, "final"), "F");
  if (record) store.updateRecord(out, date, record);
};
const TWO_WEEKS = "2026-12-01T21:00:00.000Z";
const ONE_WEEK = "2026-12-08T21:00:00.000Z";

test("fromMeeting collects from the skipped meeting's week, and refresh keeps that start until it is reset", async (t) => {
  const s = setupWithRange(t, ["sealed", "sealed", "sealed", "sealed"]);
  const start = (options) => startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, ...options });
  assert.equal((await start({ fromMeeting: "2026-12-09" })).range.start.toISOString(), TWO_WEEKS);
  assert.equal(store.readRecord(s.out, "2026-12-16").snapshotRange.start, TWO_WEEKS);
  const again = await start({ refresh: true });
  assert.deepEqual([again.range.start.toISOString(), again.range.end.toISOString()], [TWO_WEEKS, "2026-12-15T05:01:59.999Z"]);
  fs.writeFileSync(again.snapshotPath, "읽을 수 없는 스냅샷");
  assert.equal((await start({ refresh: true })).range.start.toISOString(), TWO_WEEKS);
  assert.equal((await start({ refresh: true, fromMeeting: "2026-12-16" })).range.start.toISOString(), ONE_WEEK);
});

test("refresh after a failed first collection keeps the skipped meeting's week", async (t) => {
  const s = setupWithRange(t, ["partial", "sealed"]);
  await assert.rejects(startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, fromMeeting: "2026-12-09" }), { code: "WEEKLY_COLLECT_PARTIAL" });
  const result = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, refresh: true });
  assert.equal(result.range.start.toISOString(), TWO_WEEKS);
});

test("fromMeeting must be a real date no later than the meeting and at most four weeks back", async (t) => {
  const s = setupWithRange(t, ["sealed"]);
  const start = (fromMeeting) => startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, fromMeeting });
  for (const bad of ["2026-12-17", "2026-11-17", "2025-12-09"]) await assert.rejects(start(bad), { code: "WEEKLY_FROM_MEETING_INVALID" }, bad);
  await assert.rejects(start("2026-02-30"), { code: "WEEKLY_DATE_INVALID" });
  assert.equal(s.calls.length, 0);
  assert.equal((await start("2026-11-18")).range.start.toISOString(), "2026-11-10T21:00:00.000Z");
});

test("the start guide separates finals to carry over from finals already presented", async (t) => {
  const s = setupWithRange(t, ["sealed"]);
  putFinal(s.out, "2026-11-25");
  putFinal(s.out, "2026-12-02", { status: "published", approved: true });
  putFinal(s.out, "2026-12-09", { status: "published", approved: false });
  await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, fromMeeting: "2026-12-09" });
  const lines = formatStartGuide(s.out, "2026-12-16").split("\n").map((line) => line.trim());
  assert.ok(lines.includes("수집 구간: 2026-12-02 06:00 ~ 2026-12-15 14:02 (2026-12-09 회의분부터)"), lines.join("\n"));
  assert.deepEqual(lines.filter((line) => line.includes("final.md")), [
    `함께 실을 최종본(건너뛴 회의): ${store.weekFile(s.out, "2026-12-09", "final")} (승인 전)`,
    `지난 최종본: ${store.weekFile(s.out, "2026-12-02", "final")}`,
    `이전 최종본: ${store.weekFile(s.out, "2026-11-25", "final")}`,
  ]);
});

test("the start guide says so when the skipped meeting has no stored final", async (t) => {
  const s = setupWithRange(t, ["sealed"]);
  putFinal(s.out, "2026-12-02");
  await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, fromMeeting: "2026-12-09" });
  assert.match(formatStartGuide(s.out, "2026-12-16"), /함께 실을 최종본\(건너뛴 회의\): 없다/);
});

test("the start guide marks an unapproved final and leaves weeks without that record as they are", (t) => {
  const { out } = setup(t, []);
  putFinal(out, "2026-12-02", { status: "seeded" });
  putFinal(out, "2026-12-09", { status: "published", approved: false });
  putFinal(out, "2026-11-25");
  fs.writeFileSync(store.weekFile(out, "2026-11-25", "record"), "깨진 기록");
  const lines = formatStartGuide(out, "2026-12-16").split("\n").filter((line) => line.includes("final.md"));
  assert.deepEqual(lines.map((line) => line.endsWith(" (승인 전)")), [true, false, false]);
});

const PREVIOUS_MARK = "2026-12-08T06:20:00.000Z";   // 화요일 15:20 KST
const posted = (end) => ({ status: "published", snapshotRange: { end: "2026-12-08T20:59:59.999Z" }, reviewedRange: { start: "2026-12-01T21:00:00.000Z", end } });

test("a collection starts where the last posted report was reviewed to, not where its refreshed sources end", async (t) => {
  const s = setup(t, [sealed("A", FIRST_AT)]);
  putFinal(s.out, "2026-12-02");
  putFinal(s.out, "2026-12-09", posted(PREVIOUS_MARK));
  const result = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
  assert.equal(result.range.start.toISOString(), PREVIOUS_MARK);
  const guide = formatStartGuide(s.out, "2026-12-16");
  assert.match(guide, /수집 구간: 2026-12-08 15:20 ~ 2026-12-15 14:02$/m);
  assert.match(guide, /지난 최종본: .*2026-12-09/);
  assert.equal(guide.includes("함께 실을 최종본"), false);
});

test("a posted report without the mark counts as reviewed up to its meeting, even when a week had no report", async (t) => {
  for (const [record, broken] of [[undefined, false], [{ status: "seeded" }, false], [posted("읽을 수 없는 값"), false], [undefined, true]]) {
    const s = setup(t, [sealed("A", FIRST_AT)]);
    putFinal(s.out, "2026-12-02", record);
    if (broken) fs.writeFileSync(store.weekFile(s.out, "2026-12-02", "record"), "깨진 기록");
    const result = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
    assert.equal(result.range.start.toISOString(), "2026-12-01T21:00:00.000Z");
  }
});

test("a last report more than four weeks before the usual start does not stretch the collection", async (t) => {
  for (const [date, expected] of [["2026-11-11", "2026-11-10T21:00:00.000Z"], ["2026-11-10", "2026-12-08T21:00:00.000Z"]]) {
    const s = setup(t, [sealed("A", FIRST_AT)]);
    putFinal(s.out, date);
    const result = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect });
    assert.equal(result.range.start.toISOString(), expected, date);
  }
});

test("a skipped meeting is collected from the mark of the report presented before it", async (t) => {
  const s = setup(t, [sealed("A", FIRST_AT)]);
  putFinal(s.out, "2026-12-02", posted("2026-12-01T06:20:00.000Z"));
  putFinal(s.out, "2026-12-09", posted(PREVIOUS_MARK));
  const result = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, fromMeeting: "2026-12-09" });
  assert.equal(result.range.start.toISOString(), "2026-12-01T06:20:00.000Z");
  const guide = formatStartGuide(s.out, "2026-12-16");
  assert.match(guide, /함께 실을 최종본\(건너뛴 회의\): .*2026-12-09/);
  assert.match(guide, /지난 최종본: .*2026-12-02/);
});

test("the collection ends on a whole minute", async (t) => {
  const s = setup(t, [sealed("A", FIRST_AT)]);
  const result = await startWeek(s.config, "2026-12-16", { now: () => new Date("2026-12-15T05:02:33.123Z"), collect: s.collect });
  assert.equal(result.range.end.toISOString(), "2026-12-15T05:01:59.999Z");
});

test("a retry after a failed collection keeps the skipped meeting that was asked for", async (t) => {
  const over = setupWithRange(t, ["sealed", "partial", "sealed"]);
  const start = (options) => startWeek(over.config, "2026-12-16", { now: tuesday, collect: over.collect, ...options });
  assert.equal((await start()).range.start.toISOString(), ONE_WEEK);
  await assert.rejects(start({ refresh: true, fromMeeting: "2026-12-09" }), { code: "WEEKLY_COLLECT_PARTIAL" });
  assert.equal((await start({ refresh: true })).range.start.toISOString(), TWO_WEEKS);

  for (const refresh of [false, true]) {
    const s = setup(t, [sealed("A", FIRST_AT)]);
    const failing = async () => { throw new Error("network"); };
    await assert.rejects(startWeek(s.config, "2026-12-16", { now: tuesday, collect: failing, fromMeeting: "2026-12-09" }), /network/);
    const result = await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, refresh });
    assert.equal(result.range.start.toISOString(), TWO_WEEKS);
  }
});

test("startWeek names the older Notion pages whose additions it could not collect", async (t) => {
  const warnings = [];
  t.mock.method(console, "warn", (text) => warnings.push(text));
  const skippedPageUpdates = [{ db: "projects", reason: "읽지 못했다 (HTTP 503)" }, { db: "knowledgeBase", pageId: "k", title: "녹화 지식", reason: "비밀값으로 보이는 글이 있다" }, { db: "references", pageId: "r", reason: "비밀값으로 보이는 글이 있다" }];
  const s = setup(t, [{ ...sealed("A", "2026-12-15T05:02:10.000Z"), skippedPageUpdates }, sealed("A", "2026-12-15T06:02:10.000Z")]);
  const expected = ["Projects 전체: 읽지 못했다 (HTTP 503)", "녹화 지식 (Knowledge Base): 비밀값으로 보이는 글이 있다", "페이지 r (References): 비밀값으로 보이는 글이 있다"];
  assert.deepEqual((await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect })).skippedUpdates, expected);
  for (const line of expected) assert.ok(warnings.join("\n").includes(line), line);
  assert.deepEqual((await startWeek(s.config, "2026-12-16", { now: tuesday, collect: s.collect, refresh: true })).skippedUpdates, []);
});
