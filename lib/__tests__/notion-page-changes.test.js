const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { splitBlocks, changeSummary, collectPageUpdates, bodyReader } = require("../notion-page-changes");
const { blocksToMd } = require("../notion-blocks-to-md");

const START = "2026-12-29T21:00:00.000Z";   // 12/30 06:00 KST
const END = "2027-01-05T20:59:59.999Z";
const OLD = "2026-12-01T03:00:00.000Z";
const NEW = "2026-12-31T03:00:00.000Z";
const LATER = "2027-01-06T01:00:00.000Z";

const rich = (text) => [{ plain_text: text }];
const block = (type, text, created = OLD, edited = created, children) => ({
  type, created_time: created, last_edited_time: edited, [type]: text === null ? {} : { rich_text: rich(text) },
  ...(children && { has_children: true, __children: children }),
});
const row = (cells, created = OLD, edited = created) => ({ type: "table_row", created_time: created, last_edited_time: edited, table_row: { cells: cells.map(rich) } });
const split = (...blocks) => splitBlocks(blocks, START, END);
const md = (blocks) => blocksToMd(blocks).trim();

test("a paragraph belongs to this week only when it was added or edited inside the range", () => {
  const { changed, earlier, changedAt } = split(
    block("paragraph", "옛 결과"),
    block("paragraph", "시작 시각에 추가", START),
    block("paragraph", "옛 문단을 고침", OLD, NEW),
    block("paragraph", "끝 시각에 추가", END),
    block("paragraph", "구간 뒤에 추가", LATER),
  );
  assert.equal(md(changed), "시작 시각에 추가\n\n옛 문단을 고침\n\n끝 시각에 추가");
  assert.equal(md(earlier), "옛 결과");
  assert.equal(changedAt, END);
});

test("a paragraph added inside the range stays in it when it is edited again later", () => {
  const { changed, changedAt } = split(block("paragraph", "추가한 글", NEW, LATER));
  assert.equal(md(changed), "추가한 글");
  assert.equal(changedAt, NEW);
});

test("a nested addition carries the line above it, marked as old, and its old neighbours stay earlier", () => {
  const { changed, earlier } = split(block("bulleted_list_item", "보드 시험", OLD, OLD, [
    block("bulleted_list_item", "옛 회차"), block("bulleted_list_item", "새 회차", NEW),
  ]), block("bulleted_list_item", "다른 일"));
  assert.equal(md(changed), "- 보드 시험 (구간 전에 쓴 줄)\n\n  - 새 회차");
  assert.equal(md(earlier), "- 보드 시험\n\n  - 옛 회차\n\n- 다른 일");
});

test("a carried line with line breaks stays one marked line, and a parent without text gets no mark", () => {
  const added = block("paragraph", "새 결과", NEW);
  assert.equal(md(split(block("toggle", "첫 줄\n둘째 줄", OLD, OLD, [added])).changed).split("\n").filter((line) => line.includes("줄")).join("|"),
    "첫 줄 둘째 줄 (구간 전에 쓴 줄)");
  assert.ok(!md(split(block("column", null, OLD, OLD, [added])).changed).includes("구간 전에 쓴 줄"));
});

test("an edited parent line does not make the unchanged lines below it new", () => {
  const { changed, earlier } = split(block("bulleted_list_item", "고친 윗줄", OLD, NEW, [block("bulleted_list_item", "옛 하위 줄")]));
  assert.equal(md(changed), "- 고친 윗줄");
  assert.match(md(earlier), /옛 하위 줄/);
});

test("a table keeps its header on both sides and only the changed rows count as new", () => {
  const table = { ...block("table", null, OLD, NEW), has_children: true, __children: [row(["항목", "값"]), row(["A", "1"]), row(["B", "2"], NEW)] };
  const { changed, earlier } = split(table);
  assert.equal(md(changed), "| 항목 | 값 (구간 전에 쓴 줄) |\n| --- | --- |\n| B | 2 |");
  assert.equal(md(earlier), "| 항목 | 값 |\n| --- | --- |\n| A | 1 |");
  assert.deepEqual(split({ ...table, __children: [row(["항목", "값"]), row(["A", "1"])] }).changed, []);
});

const heading = (text, created = NEW) => block("heading_3", text, created);

test("the summary takes the result from a dated heading whatever mark separates it", () => {
  for (const [title, line] of [
    ["2026-12-31 보강 — 8시간 녹화 통과", "2026-12-31 추가: 8시간 녹화 통과"],
    ["2026-12-31 보강 · 8시간 녹화 통과", "2026-12-31 추가: 8시간 녹화 통과"],
    ["2026-12-31 · 8시간 녹화 통과", "2026-12-31 추가: 8시간 녹화 통과"],
    ["2026-12-31 정정: 값은 12개", "2026-12-31 추가: 값은 12개"],
    ["2026-12-31 보강 2 (재시험 완료)", "2026-12-31 추가: 재시험 완료"],
    ["2026-12-30~31 · 두 번 통과", "2026-12-30 추가: 두 번 통과"],
    ["2026-12-31 보강 4채널 통과", "2026-12-31 추가: 4채널 통과"],
    ["2026-12-31 4채널 통과", "2026-12-31 추가: 4채널 통과"],
    ["2026-12-31 보강: -70 dBm", "2026-12-31 추가: -70 dBm"],
    ["2026-12-31 -70 dBm", "2026-12-31 추가: -70 dBm"],
    ["2026-12-31 추가한 값 확인", "2026-12-31 추가: 추가한 값 확인"],
  ]) assert.equal(changeSummary([heading(title), block("paragraph", "본문", NEW)], NEW), line, title);
});

test("a heading without a result borrows the first text below it", () => {
  for (const title of ["2026-12-31 보강", "2026-12-31", "2026-12-31 이후 바뀜", "2026-12-31 보강 2"]) {
    const text = changeSummary([heading(title), heading("세부"), block("bulleted_list_item", "세 번 모두 통과했다.", NEW)], NEW);
    assert.equal(text, "2026-12-31 추가: 세 번 모두 통과했다.", title);
  }
  const long = `${"가".repeat(150)}. ${"나".repeat(150)}.`;
  assert.equal(changeSummary([heading("2026-12-31 보강"), block("paragraph", long, NEW)], NEW), `2026-12-31 추가: ${"가".repeat(150)}.`);
  assert.equal(changeSummary([heading("2026-12-31 보강"), heading("2026-12-30 보강 — 통과")], NEW), "2026-12-30 추가: 통과");
});

test("text without a dated heading is dated by the KST day it changed", () => {
  const late = "2026-12-30T16:00:00.000Z";   // 12/31 01:00 KST
  assert.equal(changeSummary([block("paragraph", "", late), block("callout", "판단을 고쳤다.", late)], late), "2026-12-31 추가: 판단을 고쳤다.");
  assert.equal(changeSummary([heading("남은 일"), block("paragraph", "재시험", NEW)], NEW), "2026-12-31 추가: 재시험");
  assert.equal(changeSummary([heading("재시험 결과")], NEW), "2026-12-31 추가: 재시험 결과");
  assert.equal(changeSummary([heading("2026-12-31 보강")], NEW), "");
  assert.equal(changeSummary([block("paragraph", "먼저 적은 글", NEW), heading("2026-12-31 보강")], NEW), "2026-12-31 추가: 먼저 적은 글");
});

test("the summary keeps the three latest additions, newest first", () => {
  const days = ["2026-12-30", "2027-01-02", "2026-12-31", "2027-01-01"];
  assert.equal(changeSummary(days.map((d) => heading(`${d} 보강 — ${d.slice(8)}일 결과`)), NEW),
    "2027-01-02 추가: 02일 결과\n2027-01-01 추가: 01일 결과\n2026-12-31 추가: 31일 결과");
});

test("the summary names the nested text that was added, not the old line that holds it", () => {
  const { changed, changedAt } = split({ ...block("table", null), has_children: true, __children: [row(["항목", "값"]), row(["B", "2"], NEW)] });
  assert.equal(changeSummary(changed, changedAt), "2026-12-31 추가: B 2");
  const nested = split(block("bulleted_list_item", "보드 시험", OLD, OLD, [block("bulleted_list_item", "새 회차", NEW)]));
  assert.equal(changeSummary(nested.changed, nested.changedAt), "2026-12-31 추가: 새 회차");
});

test("a heading added inside an old toggle or column gives its result like one at the top", () => {
  const inside = (type, ...children) => {
    const { changed, changedAt } = split(block(type, type === "column" ? null : "회차 기록", OLD, OLD, children));
    return changeSummary(changed, changedAt);
  };
  for (const type of ["toggle", "column"]) {
    assert.equal(inside(type, heading("2026-12-31 보강 — 8시간 녹화 통과")), "2026-12-31 추가: 8시간 녹화 통과", type);
    assert.equal(inside(type, heading("2026-12-30 보강 — 첫 시험"), block("paragraph", "본문", NEW), heading("2026-12-31 보강"), block("paragraph", "둘째 본문", NEW)),
      "2026-12-31 추가: 둘째 본문\n2026-12-30 추가: 첫 시험", type);
    assert.equal(inside(type, heading("재시험 결과")), "2026-12-31 추가: 재시험 결과", type);
  }
});

test("a dated heading takes its result only from its own box and never from the next date", () => {
  const added = (text) => block("paragraph", text, NEW);
  const column = (...children) => block("column", null, OLD, OLD, children);
  const image = block("image", null, NEW);
  for (const [name, blocks, expected] of [
    ["다음 날짜가 다른 단에 있다", [column(heading("2026-12-31 보강"), image), column(heading("2026-12-30 보강"), added("첫 시험 통과"))], "2026-12-30 추가: 첫 시험 통과"],
    ["다음 날짜가 옛 토글 안에 있다", [heading("2026-12-31 보강"), image, block("toggle", "회차 기록", OLD, OLD, [heading("2026-12-30 보강"), added("첫 시험 통과")])], "2026-12-30 추가: 첫 시험 통과"],
    ["다음 날짜 제목은 옛 글이고 안에 새 글이 있다", [heading("2026-12-31 보강"), image, block("heading_3", "2026-12-20 보강", OLD, OLD, [added("남은 시험 통과")]), heading("2026-12-30 보강 — 첫 시험")], "2026-12-30 추가: 첫 시험"],
    ["다른 단의 글에는 날짜가 없다", [column(heading("2026-12-30 보강"), image), column(added("따로 적은 글"))], "2026-12-31 추가: 따로 적은 글"],
    ["제목 아래 옛 토글에 새 글이 있다", [heading("2026-12-30 보강"), block("toggle", "회차 기록", OLD, OLD, [added("첫 시험 통과")])], "2026-12-30 추가: 첫 시험 통과"],
  ]) {
    const { changed, changedAt } = split(...blocks);
    assert.equal(changeSummary(changed, changedAt), expected, name);
  }
});

test("an addition without any text has no summary", () => {
  const { changed, changedAt } = split(block("image", null, NEW), block("divider", null, NEW), block("paragraph", "", NEW), block("paragraph", "옛 글"));
  assert.equal(changeSummary(changed, changedAt), "");
});

// --- 추가 조회 ---

const DB_IDS = {
  projects: "4430fcd4-bfba-4a46-9a1b-4520db86e883", decisionLog: "6c9fbc24-c5fb-4ca9-aa61-781cacc7ecfd",
  knowledgeBase: "ec68d6c6-6e8e-47e6-9e8c-85d13b9f1461", references: "979a9412-73d9-4fa4-be0e-cbcafc0a2505",
};
const CONFIG = { sources: { notion: { enabled: true, projectMapping: { 카메라: "pimDriverCam" } } } };
const page = (id, title, { created = OLD, report = "pim-app", date, tags = [], project } = {}) => ({
  id, url: `https://notion.invalid/${id}`, created_time: created,
  properties: {
    title: { type: "title", title: rich(title) },
    tags: { type: "multi_select", multi_select: tags.map((name) => ({ name })) },
    summary: { type: "rich_text", rich_text: rich("지난주까지의 요약") },
    ...(report && { report: { type: "select", select: { name: report } } }),
    ...(date && { date: { type: "date", date: { start: date } } }),
    ...(project && { project: { type: "relation", relation: [{ id: project }] } }),
  },
});
const addition = (text = "8시간 녹화 통과") => [block("paragraph", "옛 결과"), heading(`2026-12-31 보강 — ${text}`)];
const reply = (body, init) => new Response(JSON.stringify(body), init);

// respond가 응답을 돌려주면 그것을 쓰고, 아니면 아래 자료로 답한다.
function notion({ databases = {}, blocks = {}, pages = {}, respond = () => null }) {
  const calls = [];
  const waits = [];
  const fetchImpl = async (url, options) => {
    const [, kind, id] = String(url).match(/\/v1\/(databases|blocks|pages)\/([^/?]+)/);
    calls.push({ kind, id, body: options.body && JSON.parse(options.body), options });
    const given = respond({ kind, id, calls });
    if (given) return given;
    if (kind === "pages") return reply(pages[id]);
    const name = Object.keys(DB_IDS).find((key) => DB_IDS[key] === id);
    return reply({ results: (kind === "databases" ? databases[name] : blocks[id]) || [], has_more: false });
  };
  return { calls, waits, options: { fetchImpl, wait: async (ms) => { waits.push(ms); } } };
}
const collect = (fake, options = {}) => collectPageUpdates(CONFIG, START, END, "fixture-key", { ...fake.options, ...options });

test("an addition to an older page is collected from each of the four databases", async () => {
  const fake = notion({
    databases: { projects: [page("p", "녹화 시험")], decisionLog: [page("d", "녹화 결정", { date: "2026-12-01" })], knowledgeBase: [page("k", "녹화 지식", { tags: ["녹화"] })], references: [page("r", "녹화 자료")] },
    blocks: { p: addition(), d: addition(), k: addition(), r: addition() },
  });
  const { items, skipped } = await collect(fake);
  assert.deepEqual(skipped, []);
  assert.deepEqual(items.map((i) => i.sourceDb), ["projects", "decisionLog", "knowledgeBase", "references"]);
  assert.deepEqual(items[2], {
    source: "notion", sourceDb: "knowledgeBase", sourceId: "notion:k", pageId: "k", url: "https://notion.invalid/k",
    timestamp: NEW, date: "2026-12-31", title: "녹화 지식 (기존 페이지에 추가)", summary: "2026-12-31 추가: 8시간 녹화 통과",
    category: "pimApp", report: "pim-app", tags: ["녹화"],
    existingPage: { createdAt: OLD, changedText: "### 2026-12-31 보강 — 8시간 녹화 통과" },
  });
  // 구간 뒤에 다시 고친 페이지를 놓치지 않도록 조회에 끝 시각을 두지 않는다.
  for (const { body } of fake.calls.filter((c) => c.kind === "databases")) {
    assert.deepEqual(body.filter, { timestamp: "last_edited_time", last_edited_time: { on_or_after: START } });
  }
  assert.deepEqual(fake.calls.map((c) => c.kind), [...Array(4).fill("databases"), ...Array(4).fill("blocks")]);
});

test("an addition is kept when another paragraph is edited after the range ends", async () => {
  const fake = notion({ databases: { knowledgeBase: [page("k", "녹화 지식")] }, blocks: { k: [...addition(), block("paragraph", "다음 주 글", LATER), block("paragraph", "다음 주에 고친 글", OLD, LATER)] } });
  const [item] = (await collect(fake)).items;
  assert.equal(item.existingPage.changedText, "### 2026-12-31 보강 — 8시간 녹화 통과");
  assert.equal(item.timestamp, NEW);
});

test("a page without a report value takes its category from the title and the project it belongs to", async () => {
  const fake = notion({
    databases: { knowledgeBase: [page("k", "색 범위", { report: null, project: "proj" }), page("e", "색 범위", { report: null })] },
    blocks: { k: addition(), e: addition() }, pages: { proj: page("proj", "카메라 드라이버") },
  });
  assert.deepEqual((await collect(fake)).items.map((i) => i.category), ["pimDriverCam", undefined]);
});

test("pages that were already collected, are new, have no added text or are not reported stay out", async () => {
  const fake = notion({
    databases: {
      knowledgeBase: [page("known", "이미 모은 글"), page("new", "새 글", { created: NEW }), page("later", "다음 주 글", { created: LATER }),
        page("property", "속성만 바뀐 글"), page("image", "그림만 더한 글"), page("none", "보고하지 않는 글", { report: "none", tags: ["발표노트"] }), page("meta", "Knowledge Base")],
      decisionLog: [page("dated", "이번 주 결정", { date: "2026-12-30" })],
    },
    blocks: { known: addition(), new: addition(), later: addition(), property: [block("paragraph", "옛 글")], image: [block("image", null, NEW)], none: addition(), meta: addition(), dated: addition() },
  });
  assert.deepEqual(await collect(fake, { knownIds: new Set(["known"]) }), { items: [], skipped: [] });
  assert.deepEqual(fake.calls.filter((c) => c.kind === "blocks").map((c) => c.id), ["property", "image"]);
});

test("a database that keeps failing is reported and the others are still collected", async () => {
  const fake = notion({
    databases: { knowledgeBase: [page("k", "녹화 지식")] }, blocks: { k: addition() },
    respond: ({ id }) => (id === DB_IDS.projects ? reply({ message: "비공개 오류 본문" }, { status: 503 }) : null),
  });
  const { items, skipped } = await collect(fake);
  assert.deepEqual(items.map((i) => i.pageId), ["k"]);
  assert.deepEqual(skipped, [{ db: "projects", reason: "읽지 못했다 (HTTP 503)" }]);
  assert.equal(fake.calls.filter((c) => c.id === DB_IDS.projects).length, 4);
});

test("a throttled request waits as long as the server asks and a refused one is not repeated", async () => {
  let throttled = 0;
  const fake = notion({
    databases: { knowledgeBase: [page("k", "녹화 지식"), page("gone", "지운 글")] }, blocks: { k: addition() },
    respond: ({ id }) => {
      if (id === "k" && (throttled += 1) === 1) return reply({}, { status: 429, headers: { "retry-after": "7" } });
      return id === "gone" ? reply({}, { status: 404 }) : null;
    },
  });
  const { items, skipped } = await collect(fake);
  assert.deepEqual(items.map((i) => i.pageId), ["k"]);
  assert.deepEqual(fake.waits, [7000]);
  assert.deepEqual(skipped, [{ db: "knowledgeBase", pageId: "gone", title: "지운 글", reason: "읽지 못했다 (HTTP 404)" }]);
  assert.equal(fake.calls.filter((c) => c.id === "gone").length, 1);
});

test("collection stops asking when its time is up and names every page it did not read", async () => {
  let clock = 0;
  const fake = notion({
    databases: { knowledgeBase: [page("a", "하나"), page("b", "둘"), page("c", "셋")] }, blocks: { a: addition() },
    respond: ({ id }) => (id === "b" ? reply({}, { status: 429, headers: { "retry-after": "600" } }) : null),
  });
  const { items, skipped } = await collect(fake, { now: () => clock, wait: async (ms) => { clock += ms; } });
  assert.deepEqual(items.map((i) => i.pageId), ["a"]);
  assert.deepEqual(skipped.map(({ pageId, reason }) => [pageId, reason]), [["b", "제한 시간 안에 읽지 못했다"], ["c", "제한 시간 안에 읽지 못했다"]]);
  assert.equal(clock, 180000);
  assert.equal(fake.calls.some((c) => c.id === "c"), false);
});

test("a request that never answers is cut off and named as a timeout", async () => {
  const fake = notion({
    databases: { knowledgeBase: [page("k", "녹화 지식")] },
    respond: ({ id }) => { if (id === "k") throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); },
  });
  const { skipped } = await collect(fake);
  for (const { options } of fake.calls) assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(skipped.map(({ reason }) => reason), ["읽지 못했다 (TimeoutError)"]);
});

test("an answer that breaks off while its body arrives is asked for again", async () => {
  const broken = () => new Response(new ReadableStream({ start: (stream) => stream.error(new TypeError("terminated")) }));
  let asked = 0;
  const once = notion({ databases: { knowledgeBase: [page("k", "녹화 지식")] }, blocks: { k: addition() },
    respond: ({ id }) => (id === "k" && (asked += 1) === 1 ? broken() : null) });
  const read = await collect(once);
  assert.deepEqual([read.items.map((i) => i.pageId), read.skipped, asked], [["k"], [], 2]);
  const always = notion({ databases: { knowledgeBase: [page("k", "녹화 지식")] }, respond: ({ id }) => (id === "k" ? broken() : null) });
  assert.deepEqual((await collect(always)).skipped.map((s) => s.reason), ["읽지 못했다 (NOTION_JSON_INVALID)"]);
  assert.equal(always.calls.filter((c) => c.id === "k").length, 4);
});

test("a page whose addition looks like a credential is left out without showing the value", async () => {
  const secret = ["NOTION_API", "_KEY=", "Zx9", "Qw7Er5Ty3"].join("");
  const fake = notion({
    databases: { knowledgeBase: [page("body", "설정 기록"), page("title", `설정 ${secret}`), page("old", "옛 비밀값")] },
    blocks: { body: addition(secret), title: addition(), old: [block("paragraph", secret), ...addition()] },
  });
  const result = await collect(fake);
  assert.deepEqual(result.items.map((i) => i.pageId), ["old"]);
  assert.deepEqual(result.skipped, [
    { db: "knowledgeBase", pageId: "body", title: "설정 기록", reason: "비밀값으로 보이는 글이 있다" },
    { db: "knowledgeBase", pageId: "title", reason: "비밀값으로 보이는 글이 있다" },
  ]);
  assert.equal(JSON.stringify(result).includes("Zx9"), false);
});

test("nested lines and every result page are read, but not the pages inside a page", async () => {
  const parent = { ...block("bulleted_list_item", "보드 시험"), id: "list", has_children: true };
  const child = { ...block("child_page", null, NEW), id: "inner", has_children: true };
  let page2 = false;
  const fake = notion({
    databases: { knowledgeBase: [page("k", "녹화 지식")] }, blocks: { list: [block("bulleted_list_item", "새 회차", NEW)] },
    respond: ({ kind, id }) => {
      if (kind !== "blocks" || id !== "k") return null;
      if (!page2) { page2 = true; return reply({ results: [child, parent], has_more: true, next_cursor: "next" }); }
      return reply({ results: [heading("2026-12-31 보강 — 둘째 쪽")], has_more: false });
    },
  });
  const [item] = (await collect(fake)).items;
  assert.match(item.existingPage.changedText, /- 보드 시험 \(구간 전에 쓴 줄\)\n\n {2}- 새 회차\n\n### 2026-12-31 보강 — 둘째 쪽/);
  assert.equal(fake.calls.some((c) => c.id === "inner"), false);
});

test("bodyReader gives a whole new page and only the earlier part of an older one", async () => {
  const inner = { ...block("child_page", null, NEW), id: "inner", has_children: true };
  const fake = notion({ blocks: { k: [...addition(), block("paragraph", "다음 주 글", LATER)], n: [block("paragraph", "새 글", NEW), inner], inner: [block("paragraph", "하위 페이지 글", NEW)] } });
  const { fetchPage, fetchEarlier } = bodyReader("fixture-key", { start: START, end: END }, fake.options);
  assert.equal(await fetchEarlier("k"), "옛 결과");
  // 새 페이지는 지금까지처럼 안에 든 하위 페이지의 글까지 넘긴다.
  assert.match(await fetchPage("n"), /새 글[\s\S]*하위 페이지 글/);
});

test("a new page is still read when the lookup before it has used up the request limit", async () => {
  let refused = 0;
  const fake = notion({ blocks: { n: [block("paragraph", "새 글", NEW)] }, respond: () => ((refused += 1) <= 2 ? reply({}, { status: 429, headers: { "retry-after": "30" } }) : null) });
  assert.equal((await bodyReader("fixture-key", { start: START, end: END }, fake.options).fetchPage("n")).trim(), "새 글");
  assert.deepEqual(fake.waits, [30000, 30000]);
});
