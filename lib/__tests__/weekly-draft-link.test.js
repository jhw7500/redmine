const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { linkDocument } = require("../weekly-draft-link");

const DATE = "2026-12-16";
const HEADER = '#### <span style="color:blue">조현우</span>';
const DRAFT = `${HEADER}\n\n- 장비 A\n  - 재시도 3회로 확대\n  - 지연 20 ms\n`;
const ARTIFACT = "https://claude.ai/artifact/AAAA1111BBBB";

// 파일 탭 서버. lose가 켜지면 등록 요청을 받고도 목록에 올리지 않는다.
async function filesServer(t, { files = [], lose = false, onRequest = () => {} } = {}) {
  const requests = [];
  const uploads = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const at = new URL(req.url, "http://x");
      requests.push(`${req.method} ${at.pathname}`);
      onRequest();
      const json = (status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(value === undefined ? "" : JSON.stringify(value)); };
      if (req.headers["x-redmine-api-key"] !== "k") return json(401);
      if (req.method === "POST" && at.pathname === "/uploads.json") {
        if (req.headers["content-type"] !== "application/octet-stream") return json(406);
        const id = 70 + uploads.size;
        uploads.set(`${id}.t`, { id, filename: at.searchParams.get("filename"), digest: crypto.createHash("sha256").update(body).digest("hex") });
        return json(201, { upload: { id, token: `${id}.t` } });
      }
      if (at.pathname !== "/projects/sample/files.json") return json(404);
      if (req.method === "GET") return json(200, { files });
      const { file } = JSON.parse(body.toString("utf8"));
      if (!lose) files.push({ ...uploads.get(file.token), filename: file.filename });
      return json(204);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, requests, files };
}

async function setup(t, options = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-link-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const server = await filesServer(t, options);
  const config = { env: { outputDir: out, sectionHeader: HEADER, baseUrl: server.baseUrl, projectId: "sample", pageSuffix: "회의", apiKey: "k", githubOwner: "someone" } };
  const file = (key) => store.weekFile(out, DATE, key);
  fs.mkdirSync(store.weekDir(out, DATE), { recursive: true });
  fs.writeFileSync(file("draft"), options.draft || DRAFT);
  fs.writeFileSync(file("linkCandidates"), JSON.stringify({ items: [
    { number: 1, title: "설정 안내 1.0", folder: "manual", url: ARTIFACT, shared: false },
    { number: 2, title: "공유한 [글] *", folder: "manual", url: `${ARTIFACT}2`, shared: true },
    { number: 3, title: "", folder: "manual", url: `${ARTIFACT}3`, shared: true },
  ] }));
  const doc = path.join(out, "시험 결과(1).pdf");
  fs.writeFileSync(doc, "pdf-bytes");
  const link = (target, more = {}) => linkDocument(config, DATE, { target, under: 4, ...more });
  return { out, server, config, doc, link, draft: () => fs.readFileSync(file("draft"), "utf8") };
}
const withLine = (...lines) => DRAFT.replace("확대\n", `확대\n${lines.map((l) => `    - 자료: ${l}\n`).join("")}`);

test("a picked candidate is linked right under the chosen line and marked when it is not shared", async (t) => {
  const s = await setup(t);
  await s.link("1");
  assert.equal(s.draft(), withLine(`[설정 안내 1.0 · 요청 시 공유](${ARTIFACT})`));
  await s.link("2");
  assert.equal(s.draft(), withLine(`[설정 안내 1.0 · 요청 시 공유](${ARTIFACT})`, `[공유한 글](${ARTIFACT}2)`));
  assert.deepEqual(s.server.requests, []);
});

test("the author can say that a document is shared and give it another title", async (t) => {
  const s = await setup(t);
  await s.link("1", { shared: true, title: "설정 방법" });
  assert.equal(s.draft(), withLine(`[설정 방법](${ARTIFACT})`));
});

test("a file is uploaded once to the project's files and linked to its page", async (t) => {
  const s = await setup(t);
  await s.link(s.doc);
  assert.deepEqual(s.server.requests, ["GET /projects/sample/files.json", "POST /uploads.json", "POST /projects/sample/files.json", "GET /projects/sample/files.json"]);
  assert.equal(s.server.files[0].filename, "시험 결과(1).pdf");
  assert.equal(s.draft(), withLine(`[시험 결과(1).pdf](${s.server.baseUrl}/attachments/70)`));
  s.server.requests.length = 0;
  await s.link(s.doc, { under: 5, title: "다시" }).then(() => assert.fail("같은 문서를 두 번 링크했다"), (error) => assert.equal(error.code, "WEEKLY_LINK_EXISTS"));
  assert.deepEqual(s.server.requests, ["GET /projects/sample/files.json"]);
});

test("a file that does not show up after the upload is reported and not linked", async (t) => {
  const s = await setup(t, { lose: true });
  await assert.rejects(s.link(s.doc), { code: "REDMINE_FILE_UNVERIFIED" });
  assert.equal(s.draft(), DRAFT);
});

test("a refused upload is reported and not linked", async (t) => {
  const s = await setup(t);
  s.config.env.apiKey = "wrong";
  await assert.rejects(s.link(s.doc), { code: "REDMINE_FILE_HTTP" });
  assert.equal(s.draft(), DRAFT);
});

test("nothing is uploaded or written when the request itself is wrong", async (t) => {
  const s = await setup(t);
  for (const [target, more, code] of [
    [s.doc, { under: 1 }, "WEEKLY_LINK_LINE"], [s.doc, { under: 2 }, "WEEKLY_LINK_LINE"], [s.doc, { under: 99 }, "WEEKLY_LINK_LINE"],
    ["9", {}, "WEEKLY_LINK_TARGET"], [path.join(s.out, "없는 파일.pdf"), {}, "WEEKLY_LINK_TARGET"], [s.out, {}, "WEEKLY_LINK_TARGET"],
    ["https://docs.example.invalid/a", {}, "WEEKLY_LINK_TITLE"], [s.doc, { title: "[]" }, "WEEKLY_LINK_TITLE"], ["3", {}, "WEEKLY_LINK_TITLE"],
    [s.doc, { title: "\u{1F600}" }, "WEEKLY_LINK_TITLE"], [s.doc, { title: "https://github.com/someone/repo" }, "WEEKLY_LINK_TITLE"],
    ["http://docs.example.invalid/a", { title: "가" }, "WEEKLY_LINK_URL"], ["https://docs.example.invalid/a?token=1", { title: "가" }, "WEEKLY_LINK_URL"],
    ["https://github.com/someone/repo/blob/main/a.md", { title: "가" }, "WEEKLY_LINK_URL"],
  ]) {
    await assert.rejects(s.link(target, more), { code }, `${target} ${JSON.stringify(more)}`);
  }
  assert.deepEqual(s.server.requests, []);
  assert.equal(s.draft(), DRAFT);
});

test("an address needs the author's word before it is shown as shared, also on the same Redmine", async (t) => {
  const s = await setup(t);
  await s.link("https://docs.example.invalid/a", { title: "가" });
  await s.link(`${s.server.baseUrl}/issues/12`, { title: "나" });
  assert.equal(s.draft(), withLine("[가 · 요청 시 공유](https://docs.example.invalid/a)", `[나 · 요청 시 공유](${s.server.baseUrl}/issues/12)`));
});

test("the line to link under is counted without document links, like the evidence table and the check", async (t) => {
  const s = await setup(t);
  await s.link("1");
  await s.link("2", { under: 5 });
  assert.equal(s.draft(), `${withLine(`[설정 안내 1.0 · 요청 시 공유](${ARTIFACT})`)}    - 자료: [공유한 글](${ARTIFACT}2)\n`);
});

test("a presentation note line cannot take a document link", async (t) => {
  const draft = `${DRAFT}\n**발표노트(상세)**\n- #12 설정 노트\n- #13 시험 노트\n`;
  const s = await setup(t, { draft });
  for (const under of [7, 8, 9]) await assert.rejects(s.link("1", { under }), { code: "WEEKLY_LINK_LINE" }, `line ${under}`);
  assert.equal(s.draft(), draft);
});

test("a draft that changes during the upload is left as it is, and the uploaded file is used next time", async (t) => {
  let edit = () => {};
  const s = await setup(t, { onRequest: () => edit() });
  const file = store.weekFile(s.out, DATE, "draft");
  edit = () => fs.writeFileSync(file, `${DRAFT}  - 그사이 쓴 줄\n`);
  await assert.rejects(s.link(s.doc), { code: "WEEKLY_LINK_DRAFT_CHANGED" });
  assert.equal(s.draft(), `${DRAFT}  - 그사이 쓴 줄\n`);
  await s.link(s.doc);
  assert.equal(s.server.files.length, 1);
  assert.match(s.draft(), /확대\n    - 자료: \[시험 결과\(1\)\.pdf\][^\n]*\n  - 지연 20 ms\n  - 그사이 쓴 줄\n$/);
});
