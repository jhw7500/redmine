const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { findArtifacts, updateCandidates, renderCandidates } = require("../weekly-draft-link-candidates");

const SINCE = new Date("2026-12-09T06:00:00+09:00");
const UNTIL = new Date("2026-12-15T15:00:00+09:00");
const url = (id) => `https://claude.ai/artifact/${id}`;
const use = (at, id, name, input, cwd = "/work/manual") => ({ type: "assistant", timestamp: at, cwd, message: { content: [{ type: "tool_use", id, name, input }] } });
const answer = (at, id, text, extra = {}) => ({ type: "user", timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }], ...extra }] } });
const published = (id, title, read = "owner") => JSON.stringify({ slug: "s", title, read, url: url(id) });
const PUBLISH = "mcp__claude-artifacts__publish_files";

function transcripts(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "link-candidates-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, lines] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n");
  }
  return root;
}

test("findArtifacts lists what was published in the period with its title, folder and sharing", async (t) => {
  const root = transcripts(t, {
    "p/a.jsonl": [
      use("2026-12-10T01:00:00Z", "t1", PUBLISH, { title: "설정 안내", files: [] }),
      "not json \"tool_result\"",
      answer("2026-12-10T01:00:05Z", "t1", published("AAAAAAAAAAAA", "설정 안내")),
      use("2026-12-11T01:00:00Z", "t2", PUBLISH, { slug: "s", files: [] }),
      answer("2026-12-11T01:00:05Z", "t2", published("AAAAAAAAAAAA", "설정 안내 2판", "public")),
      use("2026-12-01T01:00:00Z", "t3", PUBLISH, { title: "지난 문서" }),
      answer("2026-12-01T01:00:05Z", "t3", published("BBBBBBBBBBBB", "지난 문서")),
      use("2026-12-15T06:00:00Z", "t6", PUBLISH, { title: "뒤에 낸 문서" }),
      answer("2026-12-15T06:00:05Z", "t6", published("EEEEEEEEEEEE", "뒤에 낸 문서")),
    ],
    "p/a/subagents/b.jsonl": [
      use("2026-12-12T01:00:00Z", "t4", "Artifact", { file_path: "/work/report/fps.html", label: "v1" }, "/work/report"),
      answer("2026-12-12T01:00:05Z", "t4", `Published /work/report/fps.html at ${url("CCCCCCCCCCCC")} (Version 2, version id 1-a)`),
      use("2026-12-12T02:00:00Z", "t5", "mcp__claude_ai_Claude_Docs__batch", { container: { kind: "project", create: { name: "도구 안내서" } }, batch: [] }, "/work/tool"),
      answer("2026-12-12T02:00:05Z", "t5", `{"ok":true,"url":"${url("DDDDDDDDDDDD")}"}`),
    ],
  });
  const { scanned, artifacts } = await findArtifacts({ root, since: SINCE, until: UNTIL });
  assert.equal(scanned, 2);
  assert.deepEqual(artifacts.map((a) => [a.title, a.folder, a.url, a.shared]), [
    ["설정 안내 2판", "manual", url("AAAAAAAAAAAA"), true],
    ["fps.html", "report", url("CCCCCCCCCCCC"), false],
    ["도구 안내서", "tool", url("DDDDDDDDDDDD"), false],
  ]);
});

test("findArtifacts ignores failed calls, plain reads and addresses that other tools print", async (t) => {
  const root = transcripts(t, { "p/a.jsonl": [
    use("2026-12-10T01:00:00Z", "t1", PUBLISH, { title: "실패" }), answer("2026-12-10T01:00:05Z", "t1", published("AAAAAAAAAAAA", "실패"), { is_error: true }),
    use("2026-12-10T02:00:00Z", "t2", "Artifact", { action: "open", url: url("BBBBBBBBBBBB") }), answer("2026-12-10T02:00:05Z", "t2", `Opened the Artifact at ${url("BBBBBBBBBBBB")}`),
    { type: "assistant", timestamp: "2026-12-10T03:00:00Z", message: { content: [{ type: "tool_use", id: "t3", name: "Bash", input: {} }, { type: "tool_use", id: "t4", name: "Artifact", input: {} }] } }, answer("2026-12-10T03:00:05Z", "t3", published("CCCCCCCCCCCC", "남의 글")),
  ] });
  assert.deepEqual((await findArtifacts({ root, since: SINCE, until: UNTIL })).artifacts, []);
});

test("findArtifacts reports zero transcripts when the folder is missing", async () => {
  assert.deepEqual(await findArtifacts({ root: "/nonexistent/projects", since: SINCE, until: UNTIL }), { scanned: 0, unread: 0, artifacts: [] });
});

test("candidate numbers stay the same when the list is read again later", async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "link-weeks-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const first = [use("2026-12-12T01:00:00Z", "t1", PUBLISH, {}), answer("2026-12-12T01:00:05Z", "t1", published("AAAAAAAAAAAA", "가"))];
  const renamed = [use("2026-12-13T01:00:00Z", "t3", PUBLISH, {}), answer("2026-12-13T01:00:05Z", "t3", published("AAAAAAAAAAAA", "가 2판"))];
  const earlier = [use("2026-12-10T01:00:00Z", "t2", PUBLISH, {}), answer("2026-12-10T01:00:05Z", "t2", published("BBBBBBBBBBBB", "나"))];
  await updateCandidates(out, "2026-12-16", { root: transcripts(t, { "p/a.jsonl": first }), since: SINCE, until: UNTIL });
  const again = await updateCandidates(out, "2026-12-16", { root: transcripts(t, { "p/a.jsonl": [...first, ...renamed], "p/b.jsonl": earlier }), since: SINCE, until: UNTIL });
  assert.deepEqual(again.items.map((item) => [item.number, item.title]), [[1, "가 2판"], [2, "나"]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.weekFile(out, "2026-12-16", "linkCandidates"), "utf8")).items, again.items);
});

test("documents linked in a report that was never presented are offered again", async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "link-weeks-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const week = (date, key, text) => { fs.mkdirSync(store.weekDir(out, date), { recursive: true }); fs.writeFileSync(store.weekFile(out, date, key), text); };
  for (const date of ["2026-12-02", "2026-12-09"]) week(date, "final", `- 장비\n  - 결과\n    - 자료: [${date} 문서](https://files.example.invalid/${date})\n`);
  store.updateRecord(out, "2026-12-16", { fromMeeting: "2026-12-09" });
  const { items } = await updateCandidates(out, "2026-12-16", { root: "/nonexistent/projects", since: SINCE, until: UNTIL });
  assert.deepEqual(items, [{ number: 1, title: "2026-12-09 문서", folder: "2026-12-09 보고서", url: "https://files.example.invalid/2026-12-09", shared: true }]);
});

test("renderCandidates numbers the documents and tells an empty list from an unread folder", () => {
  const items = [{ number: 1, title: "설정 안내", folder: "manual", url: url("AAAAAAAAAAAA"), shared: false }, { number: 2, title: "공유한 글", folder: "tool", url: url("BBBBBBBBBBBB"), shared: true }];
  assert.equal(renderCandidates({ scanned: 3, items }), `문서 1. 설정 안내 (manual, 공유 안 함)\n${url("AAAAAAAAAAAA")}\n문서 2. 공유한 글 (tool)\n${url("BBBBBBBBBBBB")}`);
  assert.match(renderCandidates({ scanned: 3, items: [] }), /찾지 못했습니다.*3개/);
  assert.match(renderCandidates({ scanned: 0, items: [] }), /읽지 못했습니다/);
  assert.match(renderCandidates({ scanned: 3, unread: 2, items }), /문서 2[\s\S]*읽지 못한 대화 기록이 2곳/);
  assert.match(renderCandidates({ scanned: 3, unread: 2, items: [] }), /찾지 못했습니다[\s\S]*읽지 못한 대화 기록이 2곳/);
  assert.match(renderCandidates({ scanned: 3, unread: 0, items: [{ ...items[0], title: "" }] }), /문서 1\. 제목 없음 \(manual, 공유 안 함\)/);
});

test("findArtifacts reads every tool that publishes, and leaves the title empty when nothing tells it", async (t) => {
  const tool = (name, id, at, input, text) => [use(at, id, `mcp__claude-artifacts__${name}`, input), answer(at, id, text)];
  const root = transcripts(t, { "p/a.jsonl": [
    ...tool("edit_version", "t1", "2026-12-10T01:00:00Z", { slug: "a" }, JSON.stringify({ slug: "a", read: "owner", url: url("AAAAAAAAAAAA") })),
    ...tool("create_from_type", "t2", "2026-12-10T02:00:00Z", { slug: "b", title: "양식으로 만든 글" }, JSON.stringify({ name: "report-type", url: url("BBBBBBBBBBBB") })),
    ...tool("publish_version", "t3", "2026-12-10T03:00:00Z", { slug: "c" }, published("CCCCCCCCCCCC", "올린 판")),
  ] });
  const { artifacts } = await findArtifacts({ root, since: SINCE, until: UNTIL });
  assert.deepEqual(artifacts.map((a) => a.title), ["", "양식으로 만든 글", "올린 판"]);
});

test("only a document that is known to be public counts as shared", async (t) => {
  const reads = ["owner", "private", "restricted", "org", "public"];
  const root = transcripts(t, { "p/a.jsonl": reads.flatMap((read, i) => [use("2026-12-10T01:00:00Z", `t${i}`, PUBLISH, {}), answer("2026-12-10T01:00:05Z", `t${i}`, published(`AAAAAAAAAAA${i}`, read, read))]) });
  const { artifacts } = await findArtifacts({ root, since: SINCE, until: UNTIL });
  assert.deepEqual(artifacts.filter((a) => a.shared).map((a) => a.title), ["public"]);
});

// 진짜 grep을 부른 뒤 after를 실행하는 grep을 앞에 끼운다.
function wrapGrep(t, after) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "link-grep-"));
  const real = spawnSync("sh", ["-c", "command -v grep"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(bin, "grep"), `#!/bin/sh\n${real} "$@"\n${after}\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  t.after(() => { process.env.PATH = before; fs.rmSync(bin, { recursive: true, force: true }); });
}
const one = (id, title) => [use("2026-12-10T01:00:00Z", "t1", PUBLISH, {}), answer("2026-12-10T01:00:05Z", "t1", published(id, title))];

test("a transcript that cannot be read is counted and does not hide the others", async (t) => {
  const root = transcripts(t, {
    "p/a.jsonl": one("AAAAAAAAAAAA", "사라질 글"),
    "p/b.jsonl": [use("2026-12-10T01:00:00Z", "t1", PUBLISH, {}), answer("2026-12-10T01:00:05Z", "t1", `"title": "잘못된 \\x 표기", "url": "${url("BBBBBBBBBBBB")}"`), ...one("CCCCCCCCCCCC", "멀쩡한 글")],
  });
  wrapGrep(t, `rm '${path.join(root, "p", "a.jsonl")}'`);
  const { unread, artifacts } = await findArtifacts({ root, since: SINCE, until: UNTIL });
  assert.equal(unread, 1);
  assert.deepEqual(artifacts.map((a) => a.title), ["", "멀쩡한 글"]);
});

test("a folder without permission is counted and does not hide the others", { skip: process.getuid?.() === 0 }, async (t) => {
  const root = transcripts(t, { "closed/a.jsonl": one("AAAAAAAAAAAA", "닫힌 글"), "open/b.jsonl": one("BBBBBBBBBBBB", "열린 글") });
  fs.chmodSync(path.join(root, "closed"), 0);
  const { scanned, unread, artifacts } = await findArtifacts({ root, since: SINCE, until: UNTIL }).finally(() => fs.chmodSync(path.join(root, "closed"), 0o755));
  assert.deepEqual([scanned, unread, artifacts.map((a) => a.title)], [1, 1, ["열린 글"]]);
});

test("a search that does not end is stopped", async (t) => {
  const root = transcripts(t, { "p/a.jsonl": one("AAAAAAAAAAAA", "글") });
  wrapGrep(t, "exec sleep 20");
  await assert.rejects(findArtifacts({ root, since: SINCE, until: UNTIL, timeoutMs: 300 }), { code: "ETIMEDOUT" });
});

test("a document linked in two skipped reports keeps the later title when the list is read again", async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "link-weeks-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  for (const [date, title] of [["2026-12-02", "초판"], ["2026-12-09", "고친 판"]]) {
    fs.mkdirSync(store.weekDir(out, date), { recursive: true });
    fs.writeFileSync(store.weekFile(out, date, "final"), `- 장비\n  - 결과\n    - 자료: [${title}](https://files.example.invalid/a)\n`);
  }
  store.updateRecord(out, "2026-12-16", { fromMeeting: "2026-12-02" });
  const read = () => updateCandidates(out, "2026-12-16", { root: "/nonexistent/projects", since: SINCE, until: UNTIL });
  assert.deepEqual((await read()).items.map((i) => i.title), ["고친 판"]);
  assert.deepEqual((await read()).items.map((i) => i.title), ["고친 판"]);
});
