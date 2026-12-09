const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { update, humanApprover } = require("../publisher");
const { startWikiServer } = require("./helpers/wiki-server");

const HEADER = '#### <span style="color:blue">조현우</span>';
const OTHER = '#### <span style="color:blue">김아무개</span>\n- 다른 팀원 내용\n';
const page = (signature) => `${OTHER}\n${HEADER}\n\n- 기존 내용\n${signature ? `\n${signature}\n\n---\n` : ""}`;
const HUMAN = "*작성: Codex 2026-12-15 17:31 | 승인: hwjo 2026-12-15 17:31*";
const AUTO = "*작성: 자동 생성 2026-12-16 06:45 | 승인: 없음*";
const DRAFT = `${HEADER}\n\n- 자동 생성 내용\n`;
const DATE = new Date("2026-12-16T00:00:00");

async function setup(t, pageText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "publisher-human-approval-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wiki = await startWikiServer(t, pageText);
  const config = { env: { apiKey: "test-key", autoApprove: true, baseUrl: wiki.baseUrl, outputDir: dir,
    outputPath: path.join(dir, "report.md"), pageSuffix: "weekly", projectId: "p", sectionHeader: HEADER, wikiUrl: "" } };
  return { wiki, config };
}

test("humanApprover returns the approver of a human-signed section and null otherwise", () => {
  assert.equal(humanApprover(`- A\n\n${HUMAN}\n\n---\n`), "hwjo 2026-12-15 17:31");
  assert.equal(humanApprover(`- A\n\n${AUTO}\n\n---\n`), null);
  assert.equal(humanApprover("- A\n- 승인: hwjo 라는 글자가 본문에 있다\n"), null);
  assert.equal(humanApprover(`- A\n\n${HUMAN}\n\n- B\n\n${AUTO}\n`), "hwjo 2026-12-15 17:31");
  assert.equal(humanApprover(`  ${HUMAN}  `), "hwjo 2026-12-15 17:31");
});

test("unattended update refuses to replace a human-approved section", async (t) => {
  const { wiki, config } = await setup(t, page(HUMAN));
  await assert.rejects(update(config, DATE, { draftContent: DRAFT }), { code: "PUBLISH_HUMAN_APPROVED" });
  assert.deepEqual(wiki.getRequests(), ["GET"]);
  assert.equal(wiki.getPutPayload(), null);
});

test("approval that lands between the first read and the write is honoured", async (t) => {
  const { wiki, config } = await setup(t, page(AUTO));
  await assert.rejects(update(config, DATE, { draftContent: DRAFT,
    onBeforeExternalWrite: async () => { wiki.setPage({ text: page(HUMAN), version: 2 }); } }), { code: "PUBLISH_HUMAN_APPROVED" });
  assert.deepEqual(wiki.getRequests(), ["GET", "GET"]);
  assert.equal(wiki.getPutPayload(), null);
});

test("unattended update still replaces a section signed 승인: 없음", async (t) => {
  const { wiki, config } = await setup(t, page(AUTO));
  const result = await update(config, DATE, { draftContent: DRAFT });
  assert.equal(result.changed, true);
  assert.ok(wiki.getPutPayload().wiki_page.text.includes("- 자동 생성 내용"));
  assert.ok(wiki.getPutPayload().wiki_page.text.includes("- 다른 팀원 내용"));
});

test("unattended update still replaces a section that has no signature", async (t) => {
  const { wiki, config } = await setup(t, page(null));
  const result = await update(config, DATE, { draftContent: DRAFT });
  assert.equal(result.changed, true);
  assert.equal(wiki.getPutPayload().wiki_page.comments, "자동 업데이트 (cron)");
});
