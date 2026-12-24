const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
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

test("an approval question nobody answers is cancelled, so the run lock is released", async (t) => {
  const { wiki, config } = await setup(t, page(AUTO));
  const script = `require(${JSON.stringify(path.resolve(__dirname, "../publisher"))}).update(${JSON.stringify({ env: { ...config.env, autoApprove: false } })},
    new Date("2026-12-16T00:00:00"), { draftContent: ${JSON.stringify(DRAFT)}, promptTimeoutMs: 100 }).then((result) => console.log("result", result));`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "inherit"], timeout: 20000 });   // 입력을 닫지 않는다
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  const [status] = await once(child, "close");
  assert.equal(status, 0, "답을 기다리며 멈추지 않는다");
  assert.match(stdout, /답이 없어[\s\S]*result undefined/);
  assert.deepEqual(wiki.getRequests(), ["GET"]);
});

const EMPTY = `${OTHER}\n${HEADER}\n\n\n---\n`;
const FIRST = { draftContent: DRAFT, emptySectionOnly: true, wikiComment: "초안 게시 (승인 전)" };

test("emptySectionOnly fills a heading-only section, signs it 승인: 없음 and keeps teammates", async (t) => {
  const { wiki, config } = await setup(t, EMPTY);
  const result = await update(config, DATE, FIRST);
  assert.equal(result.changed, true);
  const page = wiki.getPutPayload().wiki_page;
  assert.equal(page.comments, "초안 게시 (승인 전)");
  assert.match(page.text, /- 자동 생성 내용\n\n\*작성: .+ \| 승인: 없음\*/);
  assert.ok(page.text.includes("- 다른 팀원 내용"));
});

test("emptySectionOnly refuses a section that already has text, before any write", async (t) => {
  for (const text of [page(null), page(AUTO), `${OTHER}\n${HEADER}\n\n${AUTO}\n\n---\n`, `${OTHER}\n${HEADER}\n직접 쓴 한 줄\n`]) {
    const { wiki, config } = await setup(t, text);
    let notes = 0;
    await assert.rejects(update(config, DATE, { ...FIRST, loadNoteRefs: async () => { notes += 1; return []; } }), { code: "PUBLISH_SECTION_NOT_EMPTY" });
    assert.deepEqual([wiki.getRequests(), wiki.getPutPayload(), notes], [["GET"], null, 0]);
  }
});

test("emptySectionOnly refuses text that lands between the first read and the write", async (t) => {
  const { wiki, config } = await setup(t, EMPTY);
  await assert.rejects(update(config, DATE, { ...FIRST,
    onBeforeExternalWrite: async () => { wiki.setPage({ text: page(null), version: 2 }); } }), { code: "PUBLISH_SECTION_NOT_EMPTY" });
  assert.deepEqual(wiki.getRequests(), ["GET", "GET"]);
  assert.equal(wiki.getPutPayload(), null);
});

test("the reviewed range is written inside the signature and approval is still recognised", async (t) => {
  const { wiki, config } = await setup(t, EMPTY);
  await update(config, DATE, { ...FIRST, reviewedRange: "12/08 15:20 ~ 12/15 14:02" });
  const signature = wiki.getPutPayload().wiki_page.text.split("\n").filter((line) => line.includes("검토 범위"));
  assert.equal(signature.length, 1);
  assert.match(signature[0], /^\*작성: .+ \| 검토 범위: 12\/08 15:20 ~ 12\/15 14:02 \| 승인: 없음\*$/);
  assert.equal(humanApprover(`본문\n${signature[0]}`), null);
  assert.equal(humanApprover(signature[0].replace("없음", "hwjo 2026-12-15 17:31")), "hwjo 2026-12-15 17:31");
});
