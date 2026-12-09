const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { publishApproved } = require("../weekly-draft-publish");

const HEADER = '#### <span style="color:blue">조현우</span>';
const DRAFT = `${HEADER}\n\n- PIM\n  - 새 초안 내용 1.5\n`;
function setup(t, draft = DRAFT) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-publish-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  fs.mkdirSync(store.weekDir(out, "2026-12-16"), { recursive: true });
  if (draft !== null) fs.writeFileSync(store.weekFile(out, "2026-12-16", "draft"), draft);
  const calls = [];
  const config = { env: { outputDir: out, autoApprove: false, wikiUrl: "http://example.invalid/projects/p/wiki/OTHER_PAGE" } };
  return { out, calls, config };
}
const now = () => new Date("2026-12-15T08:31:00.000Z");

test("publishApproved refuses when AUTO_APPROVE is on, before calling update", async (t) => {
  const s = setup(t);
  s.config.env.autoApprove = true;
  await assert.rejects(publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); } }), { code: "WEEKLY_PUBLISH_AUTO_APPROVE" });
  assert.equal(s.calls.length, 0);
});

test("publishApproved refuses a missing or empty draft before calling update", async (t) => {
  for (const draft of [null, `${HEADER}\n\n`]) {
    const s = setup(t, draft);
    await assert.rejects(publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); } }), { code: "WEEKLY_DRAFT_MISSING" });
    assert.equal(s.calls.length, 0);
  }
});

test("publishApproved hands update only the draft and the provider, and takes the page from the meeting date", async (t) => {
  const s = setup(t);
  const update = async (config, date, options) => { s.calls.push({ config, date, options }); return undefined; };
  assert.deepEqual(await publishApproved(s.config, "2026-12-16", { provider: "codex", update, now }), { status: "not_published" });
  const call = s.calls[0];
  assert.deepEqual(Object.keys(call.options).sort(), ["draftContent", "generationProvider"]);
  assert.equal(call.options.draftContent, DRAFT);
  assert.equal(call.options.generationProvider, "codex");
  assert.equal(call.config.env.wikiUrl, "");
  assert.equal(call.config.env.outputPath, store.weekFile(s.out, "2026-12-16", "draft"));
  assert.equal(s.config.env.wikiUrl, "http://example.invalid/projects/p/wiki/OTHER_PAGE");   // 받은 config는 바꾸지 않는다
  assert.equal(call.date.getFullYear() * 10000 + (call.date.getMonth() + 1) * 100 + call.date.getDate(), 20261216);
  assert.equal(fs.existsSync(store.weekFile(s.out, "2026-12-16", "final")), false);
  assert.equal(store.readRecord(s.out, "2026-12-16"), null);
});

test("a publication is archived next to the draft and shown in the index", async (t) => {
  const s = setup(t);
  const finalSection = `${HEADER}\n\n- PIM\n  - 새 초안 내용 1.5\n\n*작성: Claude Code 2026-12-15 17:31 | 승인: hwjo 2026-12-15 17:31*\n\n---`;
  const update = async () => ({ changed: true, finalSection, remote: { version: 18 } });
  const result = await publishApproved(s.config, "2026-12-16", { update, now });
  const finalPath = store.weekFile(s.out, "2026-12-16", "final");
  assert.deepEqual(result, { status: "published", changed: true, wikiVersion: 18, finalPath });
  assert.equal(fs.readFileSync(finalPath, "utf8"), finalSection + "\n");
  const record = store.readRecord(s.out, "2026-12-16");
  assert.deepEqual([record.status, record.publishedAt, record.wikiVersion, record.provider, record.finalLines],
    ["published", "2026-12-15T08:31:00.000Z", 18, "claude", 2]);
  assert.match(fs.readFileSync(path.join(s.out, "weekly", "INDEX.md"), "utf8"), /\| 2026-12-16 \| 게시 \| - \| - \| 2026-12-15 17:31 \| 18 \| 2 \|/);
});
