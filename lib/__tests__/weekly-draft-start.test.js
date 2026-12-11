const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { startWeek, formatStartGuide } = require("../weekly-draft-start");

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
  assert.equal(result.range.end.toISOString(), "2026-12-15T05:02:00.000Z");
  const call = s.calls[0];
  assert.equal(call.config.env.reportDepth, 3);
  assert.equal(call.config.env.outputDir, dir);
  assert.equal(call.config.env.snapshotPath, path.join(dir, "snapshot.json"));
  assert.equal(call.options.snapshotPath, path.join(dir, "snapshot.json"));
  assert.equal(call.options.deps.dateRange().end.toISOString(), "2026-12-15T05:02:00.000Z");
  assert.equal(s.config.env.reportDepth, 2);
  const record = store.readRecord(s.out, "2026-12-16");
  assert.equal(record.status, "draft");
  assert.equal(record.collectedAt, "2026-12-15T05:02:10.000Z");
  assert.deepEqual(record.snapshotRange, { start: "2026-12-08T21:00:00.000Z", end: "2026-12-15T05:02:00.000Z" });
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
