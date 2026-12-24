const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { prepareEval } = require("../weekly-draft-eval");

function setup(t) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-eval-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const put = (date, key, text) => {
    fs.mkdirSync(store.weekDir(out, date), { recursive: true });
    fs.writeFileSync(store.weekFile(out, date, key), text);
  };
  const guide = path.join(out, "guide.md");
  fs.writeFileSync(guide, "# 기준");
  return { out, put, guide };
}
const now = () => new Date("2026-12-15T05:02:03.000Z");
function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(path.join(dir, e.name)).map((f) => path.join(e.name, f)) : [e.name]).sort();
}

test("prepareEval bundles the snapshot, the guide and only earlier finals", (t) => {
  const { out, put, guide } = setup(t);
  put("2026-12-02", "final", "EARLIER-FINAL\n    - 자료: [EARLIER-LINK-MARKER](https://files.example.invalid/a/1)");
  put("2026-12-09", "final", "TARGET-FINAL-MARKER");
  put("2026-12-09", "snapshot", '{"rawContent":"SNAP"}');
  put("2026-12-09", "draft", "TARGET-DRAFT-MARKER");
  put("2026-12-16", "final", "LATER-FINAL-MARKER");
  fs.writeFileSync(path.join(out, "weekly", "guide-examples.md"), "TARGET-FINAL-MARKER\nEXAMPLE-MARKER");
  const { dir, inputDir } = prepareEval(out, "2026-12-09", { guidePath: guide, now });
  assert.equal(dir, path.join(out, "weekly", "_eval", "2026-12-09", "20261215-140203"));
  assert.equal(inputDir, path.join(dir, "input"));
  assert.deepEqual(listFiles(dir), ["README.md", "input/finals/2026-12-02.md", "input/snapshot.json", "input/writing-guide.md"]);
  const all = listFiles(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
  for (const marker of ["TARGET-FINAL-MARKER", "TARGET-DRAFT-MARKER", "LATER-FINAL-MARKER", "EXAMPLE-MARKER", "EARLIER-LINK-MARKER"]) assert.equal(all.includes(marker), false, marker);
  assert.match(fs.readFileSync(path.join(dir, "README.md"), "utf8"), /input\/만 읽는다/);
  assert.throws(() => prepareEval(out, "2026-12-09", { guidePath: guide, now }), { code: "WEEKLY_EVAL_EXISTS" });
});

test("prepareEval refuses a week without a snapshot or a final", (t) => {
  const { out, put, guide } = setup(t);
  put("2026-12-09", "final", "F");
  assert.throws(() => prepareEval(out, "2026-12-09", { guidePath: guide, now }), { code: "WEEKLY_EVAL_INPUT_MISSING" });
  put("2026-12-16", "snapshot", "{}");
  assert.throws(() => prepareEval(out, "2026-12-16", { guidePath: guide, now }), { code: "WEEKLY_EVAL_INPUT_MISSING" });
  assert.equal(fs.existsSync(path.join(out, "weekly", "_eval")), false);
});

test("prepareEval cleans up a failed bundle and allows a retry at the same timestamp", (t) => {
  const { out, put, guide } = setup(t);
  const date = "2026-12-09";
  put(date, "snapshot", "{}");
  put(date, "final", "FINAL");
  fs.unlinkSync(guide);
  const prepare = () => prepareEval(out, date, { guidePath: guide, now });
  assert.throws(prepare, { code: "ENOENT", path: guide });
  const parent = path.join(out, "weekly", "_eval", date);
  assert.deepEqual(fs.existsSync(parent) ? fs.readdirSync(parent) : [], []);

  fs.writeFileSync(guide, "restored guide");
  const { inputDir } = prepare();
  fs.writeFileSync(guide, "changed guide");
  assert.throws(prepare, { code: "WEEKLY_EVAL_EXISTS" });
  assert.equal(fs.readFileSync(path.join(inputDir, "writing-guide.md"), "utf8"), "restored guide");
});

test("a completed bundle is returned even if temporary directory removal is unavailable", (t) => {
  const { out, put, guide } = setup(t);
  const date = "2026-12-09";
  put(date, "snapshot", "{}");
  put(date, "final", "FINAL");
  const remove = fs.rmSync;
  t.mock.method(fs, "rmSync", (file, options) => {
    if (path.basename(file).startsWith(".prepare-")) {
      throw Object.assign(new Error("fixture cleanup failure"), { code: "EIO" });
    }
    return remove(file, options);
  });

  const { dir, inputDir } = prepareEval(out, date, { guidePath: guide, now });
  assert.equal(fs.readFileSync(path.join(inputDir, "writing-guide.md"), "utf8"), "# 기준");
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), [path.basename(dir)]);
});

test("prepareEval names the finals to carry over and the unapproved ones in the README", (t) => {
  const { out, put, guide } = setup(t);
  put("2026-12-02", "final", "PRESENTED");
  put("2026-12-09", "final", "SKIPPED");
  store.updateRecord(out, "2026-12-09", { status: "published", approved: false });
  put("2026-12-16", "final", "TARGET");
  put("2026-12-16", "snapshot", "{}");
  const readme = (fromMeeting, at) => {
    store.updateRecord(out, "2026-12-16", { fromMeeting });
    const { dir } = prepareEval(out, "2026-12-16", { guidePath: guide, now: () => new Date(at) });
    return fs.readFileSync(path.join(dir, "README.md"), "utf8");
  };
  const carried = readme("2026-12-09", "2026-12-15T05:02:03.000Z");
  assert.match(carried, /- input\/finals\/2026-12-09\.md: 함께 실을 최종본\(건너뛴 회의\), 승인 전/);
  assert.equal(carried.includes("2026-12-02.md"), false);
  const usual = readme(undefined, "2026-12-15T05:02:04.000Z");
  assert.match(usual, /- input\/finals\/2026-12-09\.md: 승인 전/);
});
