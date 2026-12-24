const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");

function tmpOut(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const fixedNow = () => new Date("2026-12-15T05:02:00.000Z"); // 2026-12-15 14:02 KST

test("assertMeetingDate accepts only a real YYYY-MM-DD date", () => {
  assert.equal(store.assertMeetingDate("2026-12-16"), "2026-12-16");
  for (const bad of ["2026-13-01", "2026-02-30", "../2026-12-16", "2026-12-16/..", "20261216", "", " 2026-12-16"]) {
    assert.throws(() => store.assertMeetingDate(bad), { code: "WEEKLY_DATE_INVALID" }, bad);
  }
});

test("weekFile stays inside the week folder and rejects unknown keys", (t) => {
  const out = tmpOut(t);
  assert.equal(store.weekFile(out, "2026-12-16", "draft"), path.join(out, "weekly", "2026-12-16", "draft.md"));
  assert.throws(() => store.weekFile(out, "2026-12-16", "../x"), { code: "WEEKLY_FILE_UNKNOWN" });
  assert.throws(() => store.weekFile(out, "../etc", "draft"), { code: "WEEKLY_DATE_INVALID" });
});

test("updateRecord merges patches and keeps earlier fields", (t) => {
  const out = tmpOut(t);
  store.updateRecord(out, "2026-12-16", { status: "draft", collectedAt: "2026-12-15T05:00:00.000Z" }, { now: fixedNow });
  const record = store.updateRecord(out, "2026-12-16", { check: { numbersWithoutEvidence: 2 } }, { now: fixedNow });
  assert.deepEqual(record, {
    meetingDate: "2026-12-16", status: "draft", collectedAt: "2026-12-15T05:00:00.000Z",
    check: { numbersWithoutEvidence: 2 }, updatedAt: "2026-12-15T05:02:00.000Z",
  });
  assert.deepEqual(store.readRecord(out, "2026-12-16"), record);
  assert.equal(store.readRecord(out, "2026-12-09"), null);
});

test("listWeeks and previousFinals ignore _eval, stray entries and weeks without a final", (t) => {
  const out = tmpOut(t);
  const root = store.weeklyRoot(out);
  const weeks = ["2026-11-04", "2026-11-11", "2026-11-18", "2026-11-25", "2026-12-02", "2026-12-09", "2026-12-16", "2026-12-23"];
  for (const d of weeks) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.mkdirSync(path.join(root, "_eval", "2026-12-09"), { recursive: true });
  fs.mkdirSync(path.join(root, "notes"));
  fs.writeFileSync(path.join(root, "INDEX.md"), "x");
  for (const d of weeks.filter((w) => w !== "2026-11-25" && w !== "2026-12-16")) fs.writeFileSync(path.join(root, d, "final.md"), d);
  assert.deepEqual(store.listWeeks(out), weeks);
  assert.deepEqual(store.previousFinals(out, "2026-12-16").map((f) => f.meetingDate),
    ["2026-12-09", "2026-12-02", "2026-11-18", "2026-11-11", "2026-11-04"]);
  assert.deepEqual(store.previousFinals(out, "2026-12-16", 2).map((f) => f.meetingDate), ["2026-12-09", "2026-12-02"]);
  assert.equal(store.previousFinals(out, "2026-12-16")[0].path, path.join(root, "2026-12-09", "final.md"));
});

test("renderIndex lists every week newest first and survives a missing or broken record", (t) => {
  const out = tmpOut(t);
  store.updateRecord(out, "2026-12-09", { status: "seeded", finalLines: 59 }, { now: fixedNow });
  store.updateRecord(out, "2026-12-16", { status: "draft", collectedAt: "2026-12-15T05:00:00.000Z",
    check: { numbersWithoutEvidence: 2, snapshotQuotesMissing: 0, guideViolations: 1 } }, { now: fixedNow });
  store.updateRecord(out, "2026-12-23", { status: "published", collectedAt: "2026-12-22T05:00:00.000Z",
    publishedAt: "2026-12-22T08:31:00.000Z", wikiVersion: 18, finalLines: 48 }, { now: fixedNow });
  fs.mkdirSync(store.weekDir(out, "2026-12-30"), { recursive: true });
  fs.mkdirSync(store.weekDir(out, "2027-01-06"), { recursive: true });
  fs.writeFileSync(store.weekFile(out, "2027-01-06", "record"), "{broken");
  const lines = store.renderIndex(out).split("\n");
  assert.equal(lines[0], "# 주간보고 산출물 현황");
  assert.equal(lines[2], "| 회의일 | 상태 | 수집 | 점검 | 게시 | 위키 버전 | 최종본 줄 수 |");
  assert.deepEqual(lines.slice(4, 9), [
    "| 2027-01-06 | 기록 손상 | - | - | - | - | - |",
    "| 2026-12-30 | 기록 없음 | - | - | - | - | - |",
    "| 2026-12-23 | 게시 | 2026-12-22 14:00 | - | 2026-12-22 17:31 | 18 | 48 |",
    "| 2026-12-16 | 초안 | 2026-12-15 14:00 | 근거 없음 2 · 인용 불일치 0 · 기준 위반 1 | - | - | - |",
    "| 2026-12-09 | 이관 | - | - | - | - | 59 |",
  ]);
  assert.equal(fs.readFileSync(store.writeIndex(out), "utf8"), store.renderIndex(out));
  assert.equal(store.writeIndex(out), path.join(out, "weekly", "INDEX.md"));
});

test("seedWeek copies a final once and never overwrites an existing one", (t) => {
  const out = tmpOut(t);
  const src = path.join(out, "src.md");
  const snap = path.join(out, "snap.json");
  fs.writeFileSync(src, "#### 머리\n\n- A\n  - B 1.5\n");
  fs.writeFileSync(snap, '{"status":"sealed"}');
  assert.deepEqual(store.seedWeek(out, "2026-12-09", { finalPath: src, snapshotPath: snap }, { now: fixedNow }), { seeded: true });
  assert.equal(fs.readFileSync(store.weekFile(out, "2026-12-09", "final"), "utf8"), "#### 머리\n\n- A\n  - B 1.5\n");
  assert.equal(fs.readFileSync(store.weekFile(out, "2026-12-09", "snapshot"), "utf8"), '{"status":"sealed"}');
  const record = store.readRecord(out, "2026-12-09");
  assert.equal(record.status, "seeded");
  assert.equal(record.finalLines, 2);
  assert.equal(record.seededFrom, src);
  fs.writeFileSync(src, "changed");
  assert.deepEqual(store.seedWeek(out, "2026-12-09", { finalPath: src }, { now: fixedNow }), { seeded: false, reason: "final_exists" });
  assert.equal(fs.readFileSync(store.weekFile(out, "2026-12-09", "final"), "utf8"), "#### 머리\n\n- A\n  - B 1.5\n");
});

test("seed refuses to attach a snapshot to a different final and preserves published metadata", t => {
  const out = tmpOut(t);
  const date = "2026-12-09";
  const finalPath = path.join(out, "source.md");
  const snapshotPath = path.join(out, "source.json");
  fs.writeFileSync(finalPath, "original");
  fs.writeFileSync(snapshotPath, "{}");
  store.seedWeek(out, date, { finalPath });
  const published = store.updateRecord(out, date, { status: "published", wikiVersion: 7 });
  fs.writeFileSync(finalPath, "different");
  assert.throws(() => store.seedWeek(out, date, { finalPath, snapshotPath }), { code: "WEEKLY_SEED_FINAL_MISMATCH" });
  assert.equal(fs.existsSync(store.weekFile(out, date, "snapshot")), false);
  assert.deepEqual(store.readRecord(out, date), published);
  fs.writeFileSync(finalPath, "original");
  store.seedWeek(out, date, { finalPath, snapshotPath });
  assert.deepEqual(store.readRecord(out, date), published);
});
