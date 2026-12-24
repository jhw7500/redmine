const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const SUFFIX = "선행개발팀_주간_회의";

// 프로젝트 위키를 흉내 낸다. 127.0.0.1의 빈 포트에서만 듣는다. fail(method, title)이 참이면 500으로 답한다.
async function startWiki(t, { existing = [], fail = () => false } = {}) {
  const pages = new Map(existing.map((title) => [title, { text: "이미 쓴 글", version: 3 }]));
  const writes = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const title = decodeURIComponent(new URL(request.url, "http://x").pathname.split("/").pop().replace(/\.json$/, ""));
      const reply = (status, body) => { response.statusCode = status; response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(body)); };
      if (fail(request.method, title)) return reply(500, {});
      if (title === "index") return reply(200, { wiki_pages: [...pages.keys()].map((name) => ({ title: name })) });
      if (request.method === "PUT") {
        const { wiki_page: page } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        writes.push({ title, page });
        pages.set(title, { text: page.text, version: (pages.get(title)?.version || 0) + 1 });
        return reply(200, {});
      }
      return pages.has(title) ? reply(200, { wiki_page: { title, ...pages.get(title) } }) : reply(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, pages, writes, titles: () => writes.map(({ title }) => title) };
}

// 실제 .env, 알림 자격증명, 바깥 네트워크에 닿지 않는 복사본에서 래퍼를 실행한다.
async function fixture(t, baseUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scaffold-month-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "checkout");
  for (const entry of ["lib", "scripts", "templates", "repo-config.json", "translation-rules.json", "scaffold-month.js", "run-scaffold-month.sh"]) {
    fs.cpSync(path.join(ROOT, entry), path.join(root, entry), { recursive: true });
  }
  const bin = path.join(dir, "bin");
  const home = path.join(dir, "home");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(home, ".repowire"), { recursive: true });
  fs.writeFileSync(path.join(home, ".repowire/config.yaml"), "telegram:\n  bot_token: tg-token\n  chat_id: 42\nslack:\n  bot_token: xoxb-test\n  channel_id: C1\n");
  for (const name of ["curl", "notify-send"]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/${name}.log"\n`, { mode: 0o755 });
  }
  const run = (env = {}) => new Promise((resolve) => {
    const child = spawn("/usr/bin/bash", [path.join(root, "run-scaffold-month.sh")], {
      cwd: dir,
      env: { HOME: home, PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, TZ: "Asia/Seoul",
        REDMINE_BASE_URL: baseUrl, REDMINE_API_KEY: "k", PROJECT_ID: "sample", PAGE_SUFFIX: SUFFIX, TARGET_MONTH: "2027-01", ...env },
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (status) => resolve({ status, output }));
  });
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : []);
  return { root, run, alerts: () => read(path.join(root, "out/ALERT.log")), pushes: () => read(path.join(dir, "curl.log")) };
}

const JANUARY = ["2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27"].map((date) => `${date}_${SUFFIX}`);

test("the January run creates only the missing pages, puts the new year first and sends no alert", async (t) => {
  const wiki = await startWiki(t, { existing: [`2026-12-30_${SUFFIX}`, JANUARY[0]] });
  const f = await fixture(t, wiki.baseUrl);
  const { status, output } = await f.run();
  assert.equal(status, 0, output);
  assert.deepEqual(wiki.titles(), [...JANUARY.slice(1), "Wiki"]);
  assert.equal(wiki.pages.get(JANUARY[0]).text, "이미 쓴 글");
  assert.equal(wiki.writes[0].page.parent_title, "Wiki");
  assert.match(wiki.writes[0].page.text, /^# 2027-01-13 선행개발팀 주간 회의\n/);
  assert.match(wiki.pages.get("Wiki").text, /##### 2027년[\s\S]*2027-01-27[\s\S]*2027-01-06[\s\S]*##### 2026년[\s\S]*2026-12-30/);
  assert.deepEqual([f.alerts(), f.pushes()], [[], []]);
});

test("one page that cannot be created fails the run, sends one alert and keeps the others", async (t) => {
  const wiki = await startWiki(t, { fail: (method, title) => method === "PUT" && title === JANUARY[1] });
  const f = await fixture(t, wiki.baseUrl);
  const { status, output } = await f.run();
  assert.equal(status, 1, output);
  assert.deepEqual(wiki.titles(), [JANUARY[0], JANUARY[2], JANUARY[3], "Wiki"]);
  assert.equal(f.alerts().length, 1);
  assert.match(f.alerts()[0], /^\[ALERT\] .*월간 회의 페이지 생성 실패 — exit=1 /);
  assert.equal(f.pushes().length, 2);
  assert.match(f.pushes()[0], /api\.telegram\.org/);
  assert.match(f.pushes()[1], /slack\.com\/api\/chat\.postMessage/);
});

test("a start page that cannot be updated also fails the run", async (t) => {
  const wiki = await startWiki(t, { existing: JANUARY, fail: (method, title) => title === "Wiki" && method === "PUT" });
  const f = await fixture(t, wiki.baseUrl);
  const { status, output } = await f.run();
  assert.equal(status, 1, output);
  assert.equal(f.alerts().length, 1);
});

test("an unreachable server fails the run and alerts, but a preview only fails", async (t) => {
  const f = await fixture(t, "http://127.0.0.1:9");
  const preview = await f.run({ DRY_RUN: "1" });
  assert.equal(preview.status, 1, preview.output);
  assert.deepEqual([f.alerts(), f.pushes()], [[], []]);
  const real = await f.run();
  assert.equal(real.status, 1, real.output);
  assert.equal(f.alerts().length, 1);
});

test("a settings file that cannot be loaded or a missing program also alerts once", async (t) => {
  const f = await fixture(t, "http://127.0.0.1:9");
  fs.writeFileSync(path.join(f.root, ".env"), "PROJECT_ID=sample\nPAGE_SUFFIX=주간 회의\n");
  const settings = await f.run();
  assert.equal(settings.status, 127, settings.output);
  assert.deepEqual([f.alerts().length, f.pushes().length], [1, 2]);
  assert.match(f.alerts()[0], /월간 회의 페이지 생성 실패 — exit=127 /);
  assert.equal((await f.run({ DRY_RUN: "1" })).status, 127);
  fs.writeFileSync(path.join(f.root, ".env"), "PROJECT_ID='sample\n");
  assert.notEqual((await f.run()).status, 0);
  assert.equal(f.alerts().length, 2);
});
