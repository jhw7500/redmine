const { test, after } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { autoDraft, modelInvocation, draftPrompt } = require("../weekly-draft-auto");
const { sendSlackBriefing } = require("../slack-delivery");
const { gitRepo } = require("./helpers/git-repo");
const { startWikiServer } = require("./helpers/wiki-server");

// 이 파일의 시험이 어떤 이유로든 tmux를 부르면 이 PC의 진짜 세션 대신 여기서 끝난다.
const NO_TMUX = fs.mkdtempSync(path.join(os.tmpdir(), "no-tmux-"));
fs.writeFileSync(path.join(NO_TMUX, "tmux"), `#!/bin/sh\necho called >> "${NO_TMUX}/calls"\nexit 1\n`, { mode: 0o755 });
process.env.PATH = `${NO_TMUX}${path.delimiter}${process.env.PATH}`;
after(() => {
  const called = fs.existsSync(path.join(NO_TMUX, "calls"));
  fs.rmSync(NO_TMUX, { recursive: true, force: true });
  assert.equal(called, false, "tmux was called");
});

const DATE = "2026-12-16";
const HEADER = '#### <span style="color:blue">조현우</span>';
const FOREIGN = '#### <span style="color:blue">다른 사람</span>\n\n- 남의 글\n\n---';
const EMPTY_PAGE = `# 회의\n\n${HEADER}\n\n---\n\n${FOREIGN}\n`;
const TABLE = "| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |\n|---|---|---|---|---|---|\n";
const GOOD = {
  "draft.md": `${HEADER}\n\n- 장비 A\n  - 전송 재시도 3회로 확대\n`,
  "evidence.md": `${TABLE}| 4 | 3회 | snapshot | rawContent | 전송 재시도를 3회로 늘렸다 | - |\n`,
  "questions.md": "1. 현장 적용일은 언제인가?\n",
  "sources-opened.md": "- summary.md\n",
};
const tuesday = () => new Date("2026-12-15T06:00:00.000Z");

async function setup(t, { page = EMPTY_PAGE, outputs = [GOOD], review = "없음\n", pullErrors = [], droppedEvidence, notes = [{ pageId: "p1", title: "측정" }], skippedPageUpdates } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-auto-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const wiki = await startWikiServer(t, page);
  const config = {
    repos: {},
    env: {
      outputDir: out, reportDepth: 2, sectionHeader: HEADER, wikiUrl: "", autoApprove: false,
      baseUrl: wiki.baseUrl, projectId: "sample", pageSuffix: "회의", apiKey: "k", presentationNoteMode: "tagged",
      slackBriefingChannelId: "D1", slackBotToken: "xoxb-t", slackBriefingTeamId: "T1", slackBriefingBotId: "B1", slackBriefingBotUserId: "U1", slackBriefingPeerUserId: "U2",
    },
  };
  const collects = [];
  const collect = async (_config, _date, options) => {
    collects.push(options.deps.dateRange());
    const range = options.deps.dateRange();
    const snapshot = {
      status: "sealed", failures: [], contentHash: "hash-1", collectedAt: tuesday().toISOString(), presentationCandidates: [], droppedEvidence, skippedPageUpdates,
      range: { startInclusive: range.start.toISOString(), endExclusive: new Date(range.end.getTime() + 1).toISOString() },
      rawContent: "- 장비 A\n  - 전송 재시도를 3회로 늘렸다",
      sources: { git: { changeEvidence: { errors: pullErrors } }, notion: { data: notes } },
    };
    fs.mkdirSync(path.dirname(options.snapshotPath), { recursive: true });
    fs.writeFileSync(options.snapshotPath, JSON.stringify(snapshot));
    return { snapshot };
  };
  const prompts = [];
  const reviews = [];
  const runModel = async (prompt, cwd) => {
    if (/review\.md/.test(prompt)) {
      reviews.push(prompt);
      if (review) fs.writeFileSync(path.join(cwd, "review.md"), review);
      return;
    }
    const files = outputs[prompts.length];
    prompts.push({ prompt, cwd, input: fs.readdirSync(path.join(cwd, "input")).sort() });
    if (files instanceof Error) throw files;
    for (const [name, text] of Object.entries(files || {})) fs.writeFileSync(path.join(cwd, name), text);
  };
  const sent = [];
  const send = async (request) => { sent.push(request); };
  // 여는 조건이 잘못돼도 이 PC에서 쓰는 진짜 세션에 닿지 않게 한다.
  const openSession = async () => { throw new Error("not in this test"); };
  const run = (options = {}) => autoDraft(config, DATE, { now: tuesday, collect, openSession, runModel, send, fetchPage: async () => "평균 지연은 20 ms였다.", transcriptRoot: path.join(out, "transcripts"), ...options });
  const text = () => sent.map(({ briefing }) => [briefing.root, ...briefing.replies].map((m) => m.text).join("\n")).join("\n");
  return { out, wiki, config, collects, prompts, reviews, sent, run, text, file: (key) => store.weekFile(out, DATE, key) };
}

test("a clean draft is posted as not approved and the questions go only to the direct message", async (t) => {
  const s = await setup(t);
  const result = await s.run();
  assert.equal(result.status, "published");
  const posted = s.wiki.getPutPayload().wiki_page.text;
  assert.match(posted, /전송 재시도 3회로 확대/);
  assert.match(posted, /승인: 없음/);
  assert.ok(posted.includes(FOREIGN));
  assert.equal(posted.includes("현장 적용일은"), false);
  assert.deepEqual([s.prompts.length, s.reviews.length], [1, 1]);
  assert.deepEqual(s.prompts[0].input.includes("sources"), true);
  assert.equal(s.sent.length, 1);
  assert.match(s.text(), /현장 적용일은 언제인가\?/);
  assert.ok(s.text().includes(`${s.wiki.baseUrl}/projects/sample/wiki/`));
  assert.equal(store.readRecord(s.out, DATE).approved, false);
  assert.equal(fs.readFileSync(s.file("questions"), "utf8"), GOOD["questions.md"]);
});

test("the message names repositories whose pull requests could not be read", async (t) => {
  t.mock.method(console, "warn", () => {});
  const s = await setup(t, { pullErrors: [{ repository: "o/a", stage: "pull-list", message: "HTTP 502" }] });
  assert.equal((await s.run()).status, "published");
  assert.match(s.text(), /다 읽지 못한 PR[\s\S]*다시 수집[\s\S]*o\/a: HTTP 502/);
  assert.doesNotMatch(s.wiki.getPutPayload().wiki_page.text, /o\/a/);
  const failed = await setup(t, { outputs: [{}, {}, {}], pullErrors: [{ repository: "o/a", stage: "pull-list", message: "HTTP 502" }] });
  await assert.rejects(failed.run());
  assert.match(failed.text(), /다 읽지 못한 PR[\s\S]*o\/a: HTTP 502/);
  const clean = await setup(t);
  await clean.run();
  assert.doesNotMatch(clean.text(), /다 읽지 못한 PR/);
});

test("the message names repositories that are not collected and the wiki does not", async (t) => {
  t.mock.method(console, "warn", () => {});
  const withNewRepo = async (options) => {
    const s = await setup(t, options);
    const camera = gitRepo(path.join(s.out, "projects/camera"), "https://github.com/acme/camera.git", "2026-12-10T09:00:00+09:00");
    gitRepo(path.join(s.out, "projects/new-tool"), "https://github.com/acme/new-tool.git", "2026-12-10T09:00:00+09:00");
    s.config.repos = { camera: { path: camera } };
    s.config.env.githubOwner = "acme";
    return s;
  };
  const s = await withNewRepo();
  assert.equal((await s.run()).status, "published");
  assert.match(s.text(), /수집하지 않은 저장소[\s\S]*new-tool: 커밋 1건/);
  assert.doesNotMatch(s.wiki.getPutPayload().wiki_page.text, /new-tool/);
  const failed = await withNewRepo({ outputs: [{}, {}, {}] });
  await assert.rejects(failed.run());
  assert.match(failed.text(), /수집하지 않은 저장소[\s\S]*new-tool: 커밋 1건/);
  const clean = await setup(t);
  await clean.run();
  assert.doesNotMatch(clean.text(), /수집하지 않은 저장소/);
});

test("the message names what was left out because it looked like a password", async (t) => {
  const s = await setup(t, { droppedEvidence: [{ source: "issue", repo: "a", ref: "o/a#7", kind: "credential_url" }] });
  await s.run();
  assert.match(s.text(), /비밀번호로 보여 뺀 자료[\s\S]*a o\/a#7 \(credential_url\)/);
  assert.doesNotMatch(s.wiki.getPutPayload().wiki_page.text, /o\/a#7/);
  const failed = await setup(t, { outputs: [{}, {}, {}], droppedEvidence: [{ source: "issue", repo: "a", ref: "o/a#7", kind: "credential_url" }] });
  await assert.rejects(failed.run());
  assert.match(failed.text(), /비밀번호로 보여 뺀 자료[\s\S]*a o\/a#7/);
  const clean = await setup(t);
  await clean.run();
  assert.doesNotMatch(clean.text(), /비밀번호로 보여/);
});

test("the message names additions to older pages that were not read, and the wiki does not", async (t) => {
  t.mock.method(console, "warn", () => {});
  const skippedPageUpdates = [{ db: "knowledgeBase", pageId: "k", title: "녹화 지식", reason: "읽지 못했다 (HTTP 503)" }];
  const s = await setup(t, { skippedPageUpdates });
  assert.equal((await s.run()).status, "published");
  assert.match(s.text(), /모으지 못한 Notion 추가 내용[\s\S]*녹화 지식 \(Knowledge Base\): 읽지 못했다 \(HTTP 503\)/);
  assert.doesNotMatch(s.wiki.getPutPayload().wiki_page.text, /녹화 지식/);
  const failed = await setup(t, { outputs: [{}, {}, {}], skippedPageUpdates });
  await assert.rejects(failed.run());
  assert.match(failed.text(), /모으지 못한 Notion 추가 내용[\s\S]*녹화 지식/);
  const clean = await setup(t);
  await clean.run();
  assert.doesNotMatch(clean.text(), /모으지 못한 Notion/);
});

test("a draft that reports what an older page already said is repaired before it is posted", async (t) => {
  const notes = [{ pageId: "k", title: "녹화 지식 (기존 페이지에 추가)", date: "2026-12-14", existingPage: { createdAt: "2026-11-01T00:00:00.000Z", changedText: "8시간 녹화를 마쳤다." } }];
  const old = { ...GOOD, "evidence.md": `${TABLE}| 4 | 3회 | notion | 본문 | 지난달에 재시도를 3회로 늘렸다 | - |\n` };
  const s = await setup(t, { outputs: [old, GOOD], notes });
  const asked = [];
  const result = await s.run({ fetchPage: async () => assert.fail("기존 페이지를 통째로 읽었다"), fetchEarlier: async (id) => { asked.push(id); return "지난달에 재시도를 3회로 늘렸다."; } });
  assert.equal(result.status, "published");
  assert.deepEqual(asked, ["k"]);
  assert.match(s.prompts[1].prompt, /- 근거표 L3 \(초안 L4\): 이번에 바뀐 내용의 근거가 없다/);
  const stubborn = await setup(t, { outputs: [old, old, old], notes });
  await assert.rejects(stubborn.run({ fetchEarlier: async () => "지난달에 재시도를 3회로 늘렸다." }), { code: "WEEKLY_AUTO_NOT_READY" });
  assert.equal(stubborn.wiki.getPutPayload(), null);
});

test("a new page's body reaches the draft even when Notion first refuses the request", async (t) => {
  const s = await setup(t);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(String(url), /\/v1\/blocks\/p1\/children/);
    calls += 1;
    return calls === 1 ? new Response("{}", { status: 429 }) : Response.json({ results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "평균 지연은 20 ms였다." }] } }], has_more: false });
  });
  let body;
  await s.run({ fetchPage: undefined, publish: false, runModel: async (_prompt, cwd) => {
    body ||= fs.readFileSync(path.join(cwd, "input/sources/notion-p1.md"), "utf8");
    fs.writeFileSync(path.join(cwd, "review.md"), "없음\n");
    for (const [name, text] of Object.entries(GOOD)) fs.writeFileSync(path.join(cwd, name), text);
  } });
  assert.equal(calls, 2);
  assert.match(body, /평균 지연은 20 ms였다\./);
});

test("both the writer and the reviewer are told what the two parts of an older page mean", async (t) => {
  const s = await setup(t, { notes: [{ pageId: "k", title: "녹화 지식 (기존 페이지에 추가)", existingPage: { createdAt: "2026-11-01T00:00:00.000Z", changedText: "새 글" } }] });
  let body;
  await s.run({ fetchEarlier: async () => "옛 글", runModel: async (prompt, cwd) => {
    body ||= fs.readFileSync(path.join(cwd, "input/sources/notion-k.md"), "utf8");
    fs.writeFileSync(path.join(cwd, "review.md"), "없음\n");
    if (!/review\.md/.test(prompt)) for (const [name, text] of Object.entries(GOOD)) fs.writeFileSync(path.join(cwd, name), text);
    const parts = body.match(/^# (\[[^\]]+\])/gm).map((line) => line.slice(2));
    assert.equal(parts.length, 2);
    for (const part of parts) assert.ok(prompt.includes(part), part);
    for (const mark of ["(기존 페이지에 추가)", "(구간 전에 쓴 줄)"]) assert.ok(prompt.includes(mark), mark);
  } });
});

test("a session for the answers opens after posting, and the message says where", async (t) => {
  const s = await setup(t);
  s.config.env.weeklyAnswerSession = "on";
  s.config.env.claudeCli = "claude-x";
  process.env.REDMINE_API_KEY = "server-key";
  t.after(() => { delete process.env.REDMINE_API_KEY; });
  const opened = [];
  const openSession = async (request) => {
    opened.push({ ...request, posted: s.wiki.getPutPayload() !== null, sent: s.sent.length, message: fs.readFileSync(request.messagePath, "utf8") });
    return "https://claude.ai/code/session_X1";
  };
  const result = await s.run({ openSession });
  assert.equal(opened.length, 1);
  const [{ cli, env, meetingDate, weekDir, posted, sent, message }] = opened;
  assert.deepEqual([cli, meetingDate, weekDir, posted, sent], ["claude-x", DATE, store.weekDir(s.out, DATE), true, 0]);
  assert.equal(env.PATH, process.env.PATH);
  assert.equal(JSON.stringify(env).includes("server-key"), false);
  assert.match(message, /현장 적용일은 언제인가\?/);
  assert.match(s.sent[0].briefing.root.text, /"주간보고 12\/16" https:\/\/claude\.ai\/code\/session_X1/);
  assert.match(fs.readFileSync(result.messagePath, "utf8"), /session_X1/);
});

test("a session that does not open changes nothing but one line of the message", async (t) => {
  const s = await setup(t);
  s.config.env.weeklyAnswerSession = "on";
  const result = await s.run({ openSession: async () => { throw new Error("tmux: not found"); } });
  assert.equal(result.status, "published");
  assert.match(s.text(), /확인하지 못했습니다\. "주간보고 12\/16"이 보이지 않으면/);
  assert.match(s.text(), /현장 적용일은 언제인가\?/);
  assert.doesNotMatch(s.text(), /tmux/);
});

test("the session opens even when the direct message fails, and not when nothing was posted or it is off", async (t) => {
  const opened = [];
  const openSession = async ({ meetingDate }) => { opened.push(meetingDate); return "https://claude.ai/code/session_X1"; };
  const failing = await setup(t);
  failing.config.env.weeklyAnswerSession = "on";
  await assert.rejects(failing.run({ openSession, send: async () => { throw new Error("slack down"); } }), { code: "WEEKLY_AUTO_MESSAGE_FAILED" });
  assert.equal(opened.length, 1);
  const filled = await setup(t, { page: EMPTY_PAGE.replace(`${HEADER}\n\n`, `${HEADER}\n\n- 직접 쓴 글\n\n`) });
  filled.config.env.weeklyAnswerSession = "on";
  assert.equal((await filled.run({ openSession })).status, "section_filled");
  const rehearsal = await setup(t);
  rehearsal.config.env.weeklyAnswerSession = "on";
  assert.equal((await rehearsal.run({ openSession, publish: false })).status, "rehearsed");
  const off = await setup(t);
  off.config.env.weeklyAnswerSession = "off";
  assert.equal((await off.run({ openSession })).status, "published");
  assert.doesNotMatch(off.text(), /답할 세션/);
  assert.equal(opened.length, 1);
});

test("a week that is already posted is left alone", async (t) => {
  const s = await setup(t);
  store.updateRecord(s.out, DATE, { status: "published" });
  assert.equal((await s.run()).status, "already_published");
  assert.deepEqual([s.collects.length, s.prompts.length, s.sent.length, s.wiki.getRequests().length], [0, 0, 0, 0]);
});

test("a draft someone already wrote is kept and reported", async (t) => {
  const s = await setup(t);
  fs.mkdirSync(store.weekDir(s.out, DATE), { recursive: true });
  fs.writeFileSync(s.file("draft"), "사람이 쓴 초안\n");
  assert.equal((await s.run()).status, "draft_exists");
  assert.equal(fs.readFileSync(s.file("draft"), "utf8"), "사람이 쓴 초안\n");
  assert.deepEqual([s.prompts.length, s.wiki.getRequests().length], [0, 0]);
  assert.match(s.text(), /초안 파일이 이미 있어/);
  const other = await setup(t);
  fs.mkdirSync(store.weekDir(other.out, DATE), { recursive: true });
  fs.writeFileSync(other.file("questions"), "사람이 쓴 질문\n");
  assert.equal((await other.run()).status, "draft_exists");
  assert.equal(fs.readFileSync(other.file("questions"), "utf8"), "사람이 쓴 질문\n");
});

test("a file someone writes while the run is working is kept and nothing is posted", async (t) => {
  for (const [when, key] of [["draft", "draft"], ["draft", "questions"], ["review", "draft"]]) {
    const s = await setup(t);
    const runModel = async (prompt, cwd) => {
      const reviewing = /review\.md/.test(prompt);
      for (const [name, text] of Object.entries(reviewing ? { "review.md": "없음\n" } : GOOD)) fs.writeFileSync(path.join(cwd, name), text);
      if (reviewing === (when === "review")) fs.writeFileSync(s.file(key), "사람이 쓴 글\n");
    };
    await assert.rejects(s.run({ runModel }), { code: "WEEKLY_AUTO_FILES_CHANGED" }, `${when} ${key}`);
    assert.equal(fs.readFileSync(s.file(key), "utf8"), "사람이 쓴 글\n");
    assert.equal(s.wiki.getPutPayload(), null);
    assert.match(s.text(), /올리지 않았습니다/);
  }
});

test("Slack settings the sender would refuse stop the run before anything is collected, written or posted", async (t) => {
  const keys = ["slackBotToken", "slackBriefingChannelId", "slackBriefingTeamId", "slackBriefingBotId", "slackBriefingBotUserId", "slackBriefingPeerUserId"];
  for (const [key, value] of [...keys.map((name) => [name, ""]), ...keys.map((name) => [name, "C1"])]) {
    const s = await setup(t);
    s.config.env[key] = value;
    await assert.rejects(s.run(), { code: "WEEKLY_AUTO_SLACK_SETTINGS" }, `${key}=${value}`);
    assert.deepEqual([s.collects.length, s.prompts.length, s.wiki.getRequests().length], [0, 0, 0]);
    assert.equal((await s.run({ publish: false })).status, "rehearsed");
  }
});

test("a section that already has text is not overwritten; the draft and questions still arrive", async (t) => {
  const s = await setup(t, { page: EMPTY_PAGE.replace(`${HEADER}\n\n`, `${HEADER}\n\n- 직접 쓴 글\n\n`) });
  assert.equal((await s.run()).status, "section_filled");
  assert.equal(s.wiki.getPutPayload(), null);
  assert.match(s.text(), /위키에 이미 글이 있어/);
  assert.match(s.text(), /현장 적용일은 언제인가\?/);
});

test("problems found by the checks are handed back once before posting", async (t) => {
  const s = await setup(t, { outputs: [{ ...GOOD, "evidence.md": TABLE }, GOOD] });
  assert.equal((await s.run()).status, "published");
  assert.equal(s.prompts.length, 2);
  assert.match(s.prompts[1].prompt, /L4/);
  assert.doesNotMatch(s.wiki.getPutPayload().wiki_page.text, /수치 확인 필요/);
});

test("what a second reader finds is handed back once before posting", async (t) => {
  const narrowed = { ...GOOD, "draft.md": GOOD["draft.md"].replace("전송 재시도", "시험 보드의 전송 재시도") };
  const s = await setup(t, { outputs: [GOOD, narrowed], review: "- L4: 시험 보드에서만 늘렸다.\n  원문: 시험 보드\n" });
  assert.equal((await s.run()).status, "published");
  assert.deepEqual([s.prompts.length, s.reviews.length], [2, 1]);
  assert.match(s.prompts[1].prompt, /L4: 시험 보드에서만 늘렸다\.\n {2}원문: 시험 보드/);
  assert.match(s.wiki.getPutPayload().wiki_page.text, /시험 보드의 전송 재시도/);
});

test("a review waits for a complete draft and is never dropped for its format", async (t) => {
  const s = await setup(t, { outputs: [{}, GOOD, GOOD], review: "L4가 원문보다 넓다.\n" });
  assert.equal((await s.run()).status, "published");
  assert.deepEqual([s.prompts.length, s.reviews.length], [3, 1]);
  assert.match(s.prompts[2].prompt, /L4가 원문보다 넓다/);
});

test("a draft nobody reviewed is not posted", async (t) => {
  const s = await setup(t, { review: "" });
  await assert.rejects(s.run(), { code: "WEEKLY_AUTO_NOT_REVIEWED" });
  assert.equal(s.wiki.getRequests().length, 0);
  assert.match(s.text(), /올리지 않았습니다/);
});

test("a quote that is still not in the sources after the repairs stops the posting", async (t) => {
  const invented = { ...GOOD, "evidence.md": GOOD["evidence.md"].replace("snapshot", "notion").replace("전송 재시도를 3회로 늘렸다", "재시도 3회를 현장에서 확인했다") };
  const s = await setup(t, { outputs: [invented, invented, invented] });
  await assert.rejects(s.run(), { code: "WEEKLY_AUTO_NOT_READY" });
  assert.equal(s.prompts.length, 3);
  assert.equal(s.wiki.getRequests().length, 0);
  assert.match(s.text(), /올리지 않았습니다/);
  assert.match(s.text(), /인용이 원문에 없다/);
});

test("a short piece added to a real quote cannot carry a number past the checks", async (t) => {
  const files = { ...GOOD,
    "draft.md": GOOD["draft.md"].replace("전송 재시도 3회로 확대", "평균 지연 99 ms"),
    "evidence.md": `${TABLE}| 4 | 99 | notion | p1 | 평균 지연은 20 ms였다. … 99 ms | - |\n` };
  const s = await setup(t, { outputs: [files, files, files] });
  await assert.rejects(s.run(), { code: "WEEKLY_AUTO_NOT_READY" });
  assert.equal(s.wiki.getRequests().length, 0);
});

test("review findings that no repair run received stop the posting", async (t) => {
  const late = await setup(t, { outputs: [{}, {}, GOOD], review: "- L4: 시험 보드에서만 늘렸다.\n" });
  await assert.rejects(late.run(), { code: "WEEKLY_AUTO_NOT_READY" });
  assert.deepEqual([late.prompts.length, late.reviews.length, late.wiki.getRequests().length], [3, 1, 0]);
  assert.match(late.text(), /시험 보드에서만 늘렸다/);
  const clean = await setup(t, { outputs: [{}, {}, GOOD] });
  assert.equal((await clean.run()).status, "published");
});

test("a review finding written before the first list item reaches the repair", async (t) => {
  for (const review of ["L4: 첫째 문제다.\n- L3: 둘째 문제다.\n", "L4: 첫째 문제다.\n\n- 없음\n"]) {
    const s = await setup(t, { outputs: [GOOD, GOOD], review });
    assert.equal((await s.run()).status, "published");
    assert.equal(s.prompts.length, 2);
    assert.match(s.prompts[1].prompt, /첫째 문제다/);
  }
});

test("a review that found nothing is not a finding, however it says so", async (t) => {
  for (const review of ["없음", "- 없음", "**없음**", "문제가 없음", "문제 없습니다.", "# 대조 결과\n\n없음\n", "# 2026-12-16 회의 대조 결과\n\n없음\n", "## 초안과 원문의 대조\n없음", "대조 결과: 없음", "발견한 문제가 없음"]) {
    const s = await setup(t, { outputs: [GOOD], review });
    assert.equal((await s.run()).status, "published", review);
    assert.equal(s.prompts.length, 1, review);
  }
});

test("a finding written as a heading is a finding even above a plain nothing", async (t) => {
  for (const review of ["# L4가 원문보다 넓다\n\n없음\n", "## 2026-12-21 L4 날짜가 원문과 다르다\n\n## 그 밖의 문제\n\n없음\n", "# 대조 결과\n\n## 문제 2건: 기준일이 다르다\n\n없음\n", "## 미실시 날짜가 원문과 다르다\n\n## 그 밖의 문제\n\n없음\n", "# 2026-12-09 미실시 날짜가 원문과 다른 시험 결과\n\n없음\n", "## 2026-12-16 문제 2건\n\n없음\n", "# 2026-12-16 대조 결과\n\n- L4: 넓다.\n", "발견한 문제: L4가 넓다\n", "대조 결과: L4 말고는 없음\n"]) {
    const s = await setup(t, { outputs: [GOOD, GOOD], review });
    assert.equal((await s.run()).status, "published", review);
    assert.equal(s.prompts.length, 2, review);
    assert.match(s.prompts[1].prompt, /L4|2건|미실시 날짜가/, review);
  }
});

test("evidence that cannot be compared with the sources stops the posting", async (t) => {
  const row = (quote) => `| 4 | 3회 | snapshot | rawContent | ${quote} | - |\n`;
  const invented = "모든 장비에서 재시도 3회를 확인했다";
  const cases = {
    "raw pipe": `${TABLE}${row(`${invented} | 끝`)}`,
    "wrong header": `${TABLE.replace("초안 줄 번호", "초안 줄번호")}${row(invented)}`,
    "blank line inside the table": `${GOOD["evidence.md"]}\n${row(invented)}`,
    "second table with a wrong header": `${GOOD["evidence.md"]}\n${TABLE.replace("원문 인용", "인용")}${row(invented)}`,
    "no rows": TABLE,
    "no table": "근거를 확인했다.\n",
  };
  for (const [name, evidence] of Object.entries(cases)) {
    const files = { ...GOOD, "evidence.md": evidence };
    const s = await setup(t, { outputs: [files, files, files] });
    await assert.rejects(s.run(), { code: "WEEKLY_AUTO_NOT_READY" }, name);
    assert.equal(s.prompts.length, 3, name);
    assert.equal(s.wiki.getRequests().length, 0, name);
  }
});

test("text the checks never read stops the posting", async (t) => {
  for (const extra of ["**검토 필요(자동)**\n- 장비 B 지연 99 ms\n", "#### 장비 B 지연 99 ms\n"]) {
    const files = { ...GOOD, "draft.md": `${GOOD["draft.md"]}${extra}` };
    const s = await setup(t, { outputs: [files, files, files] });
    await assert.rejects(s.run(), { code: "WEEKLY_AUTO_NOT_READY" }, extra);
    assert.match(s.prompts[1].prompt, /점검이 읽지 않는 줄/);
    assert.equal(s.wiki.getRequests().length, 0);
  }
});

test("a number that its evidence row does not settle is still posted with a mark", async (t) => {
  const files = { ...GOOD, "draft.md": GOOD["draft.md"].replace("3회로 확대", "3회로 확대, 지연 99 ms") };
  const s = await setup(t, { outputs: [files, files, files] });
  assert.equal((await s.run()).status, "published");
  assert.match(s.wiki.getPutPayload().wiki_page.text, /99 ms \(수치 확인 필요\)/);
  assert.match(s.text(), /위키에 확인 필요로 표시한 수치[\s\S]*99/);
});

test("the review counts only what the second reader wrote, on sources the first writer could not change", async (t) => {
  const s = await setup(t, { review: "" });
  const seen = [];
  const runModel = async (prompt, cwd) => {
    const source = path.join(cwd, "input", "sources", "summary.md");
    if (/review\.md/.test(prompt)) { seen.push(fs.readFileSync(source, "utf8"), fs.readdirSync(path.dirname(source)).includes("planted.md")); return; }
    for (const [name, text] of Object.entries({ ...GOOD, "review.md": "없음\n" })) fs.writeFileSync(path.join(cwd, name), text);
    fs.writeFileSync(source, "모든 장비에서 확인했다\n");
    fs.writeFileSync(path.join(path.dirname(source), "planted.md"), "꾸민 원문\n");
  };
  await assert.rejects(s.run({ runModel }), { code: "WEEKLY_AUTO_NOT_REVIEWED" });
  assert.match(seen[0], /전송 재시도를 3회로 늘렸다/);
  assert.equal(seen[1], false);
  assert.equal(s.wiki.getRequests().length, 0);
});

test("a model that stops or leaves no draft posts nothing and says why", async (t) => {
  for (const outputs of [[Object.assign(new Error("Claude CLI가 exit 1로 종료했습니다."), { code: "AI_QUOTA" })], [{}, {}, {}]]) {
    const s = await setup(t, { outputs });
    await assert.rejects(s.run(), (error) => ["AI_QUOTA", "WEEKLY_AUTO_NOT_READY"].includes(error.code));
    assert.equal(s.wiki.getRequests().length, 0);
    assert.equal(fs.existsSync(s.file("draft")), false);
    assert.match(s.text(), /AI_QUOTA|draft\.md/);
  }
});

test("a failure that may follow a wiki write is never described as not posted", async (t) => {
  const s = await setup(t);
  const publishDraft = async (config, date, options) => {
    if (options.update) return { status: "not_published", omitted: [] };
    throw Object.assign(new Error("위키에 써졌을 수 있다."), { code: "WEEKLY_PUBLISH_UNVERIFIED" });
  };
  await assert.rejects(s.run({ publishDraft }), { code: "WEEKLY_PUBLISH_UNVERIFIED" });
  assert.match(s.text(), /써졌을 수 있다/);
  assert.doesNotMatch(s.text(), /올리지 않았습니다/);
  // 게시 함수가 끝난 뒤의 다른 실패도 같다.
  const later = await setup(t);
  const posted = async (config, date, options) => (options.update ? { status: "not_published", omitted: [] } : { status: "published", wikiVersion: 1 });
  await assert.rejects(later.run({ publishDraft: posted }), { code: "ENOENT" });
  assert.match(later.text(), /써졌을 수 있습니다/);
  assert.doesNotMatch(later.text(), /올리지 않았습니다/);
});

test("a failure while filing the posted report still reaches the author with the questions", async (t) => {
  const s = await setup(t);
  const index = path.join(store.weeklyRoot(s.out), "INDEX.md");
  const runModel = async (prompt, cwd) => {
    if (!/review\.md/.test(prompt)) { for (const [name, text] of Object.entries(GOOD)) fs.writeFileSync(path.join(cwd, name), text); return; }
    fs.writeFileSync(path.join(cwd, "review.md"), "없음\n");
    fs.rmSync(index);   // 게시 뒤의 현황표 저장만 실패하게 한다
    fs.mkdirSync(index);
  };
  await assert.rejects(s.run({ runModel }), { code: "WEEKLY_PUBLISH_ARCHIVE_FAILED" });
  assert.equal(store.readRecord(s.out, DATE).status, "published");
  assert.ok(s.wiki.getPutPayload());
  assert.match(s.text(), /써졌을 수 있습니다/);
  assert.match(s.text(), /현장 적용일은 언제인가\?/);
  assert.doesNotMatch(s.text(), /올리지 않았습니다/);
});

test("an unreadable record is reported instead of failing silently", async (t) => {
  const s = await setup(t);
  fs.mkdirSync(store.weekDir(s.out, DATE), { recursive: true });
  fs.writeFileSync(s.file("record"), "{깨짐");
  await assert.rejects(s.run(), { code: "WEEKLY_RECORD_INVALID" });
  assert.match(s.text(), /WEEKLY_RECORD_INVALID/);
  assert.deepEqual([s.prompts.length, s.wiki.getRequests().length], [0, 0]);
});

test("a failed direct message after posting is an error but does not hide the original failure", async (t) => {
  const posted = await setup(t);
  await assert.rejects(posted.run({ send: async () => { throw new Error("slack down"); } }), (error) => {
    assert.equal(error.code, "WEEKLY_AUTO_MESSAGE_FAILED");
    assert.match(fs.readFileSync(error.message.match(/글: (.+)$/)[1], "utf8"), /현장 적용일은 언제인가\?/);
    return true;
  });
  assert.equal(store.readRecord(posted.out, DATE).status, "published");
  const failed = await setup(t, { outputs: [Object.assign(new Error("quota"), { code: "AI_QUOTA" })] });
  await assert.rejects(failed.run({ send: async () => { throw new Error("slack down"); } }), { code: "AI_QUOTA" });
});

test("a rehearsal writes the message to a file and touches neither the wiki nor Slack", async (t) => {
  const s = await setup(t);
  const result = await s.run({ publish: false });
  assert.equal(result.status, "rehearsed");
  assert.deepEqual([s.wiki.getRequests().length, s.sent.length], [0, 0]);
  assert.match(fs.readFileSync(result.messagePath, "utf8"), /현장 적용일은 언제인가\?/);
  assert.notEqual(store.readRecord(s.out, DATE).status, "published");
});

test("a status sentence that posting removes is asked about, then reported only in the direct message", async (t) => {
  const open = { ...GOOD,
    "draft.md": `${GOOD["draft.md"]}  - 장비 B 연결 끊김 미해결\n`,
    "evidence.md": `${GOOD["evidence.md"]}| 5 | - | snapshot | rawContent | 전송 재시도를 3회로 늘렸다 | - |\n` };
  const s = await setup(t, { outputs: [open, open, open] });
  assert.equal((await s.run()).status, "published");
  assert.match(s.prompts[1].prompt, /장비 B 연결 끊김 미해결/);
  assert.doesNotMatch(s.wiki.getPutPayload().wiki_page.text, /장비 B/);
  assert.match(s.text(), /위키에 싣지 않은 문장[\s\S]*장비 B 연결 끊김 미해결/);
});

test("the real Slack sender accepts the message and keeps each run's delivery apart", async (t) => {
  const s = await setup(t);
  Object.assign(s.config.env, { slackBriefingChannelId: "DPRIVATE1", slackBotToken: "xoxb-TEST", slackBriefingTeamId: "TA", slackBriefingBotId: "BA", slackBriefingBotUserId: "UBOT", slackBriefingPeerUserId: "UOWNER" });
  const posts = [];
  const reply = (body) => new Response(JSON.stringify({ ok: true, ...body }));
  const fetch = async (url, options) => {
    if (url.endsWith("/auth.test")) return reply({ team_id: "TA", bot_id: "BA", user_id: "UBOT" });
    if (url.endsWith("/conversations.info")) return reply({ channel: { id: "DPRIVATE1", is_im: true, user: "UOWNER" } });
    posts.push(JSON.parse(options.body));
    return reply({ channel: "DPRIVATE1", ts: `1234567890.${String(posts.length).padStart(6, "0")}` });
  };
  const send = (request) => sendSlackBriefing({ ...request, fetch, sleep: async () => {} });
  await assert.rejects(s.run({ send, runModel: async () => { throw Object.assign(new Error("quota"), { code: "AI_QUOTA" }); } }), { code: "AI_QUOTA" });
  const failed = posts.length;
  assert.equal(failed, 2);
  await s.run({ send, now: () => new Date("2026-12-15T07:00:00.000Z") });
  assert.ok(posts.length > failed);
  assert.deepEqual([...new Set(posts.map((p) => p.channel))], ["DPRIVATE1"]);
});

test("a snapshot collected beforehand is refreshed and keeps its skipped-meeting request", async (t) => {
  const s = await setup(t);
  fs.mkdirSync(store.weekDir(s.out, DATE), { recursive: true });
  fs.writeFileSync(s.file("snapshot"), JSON.stringify({ status: "sealed", rawContent: "이전 수집" }));
  store.updateRecord(s.out, DATE, { status: "draft", fromMeeting: "2026-12-09" });
  assert.equal((await s.run()).status, "published");
  assert.equal(s.collects[0].start.toISOString(), "2026-12-01T21:00:00.000Z");
});

// 실제로 프로세스를 띄운다. 가짜 Claude는 받은 것을 적고 네 파일을 쓴다.
function fakeClaude(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-claude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const command = path.join(dir, "claude");
  fs.writeFileSync(command, `#!${process.execPath}\nconst fs = require("node:fs");\nconst stdin = fs.readFileSync(0, "utf8");\n${body}\n`, { mode: 0o755 });
  return { command, dir };
}

test("the draft is written by a separate Claude process that sees no server key", async (t) => {
  const s = await setup(t);
  const seen = path.join(s.out, "seen.json");
  const fake = fakeClaude(t, `
    for (const [name, text] of Object.entries(${JSON.stringify(GOOD)})) fs.writeFileSync(name, text);
    fs.writeFileSync("review.md", "없음");
    if (!fs.existsSync(${JSON.stringify(seen)})) fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ stdin, cwd: process.cwd(), args: process.argv.slice(2), key: process.env.REDMINE_API_KEY || null, home: process.env.HOME }));
    console.log("완료");`);
  s.config.env.claudeCli = fake.command;
  const before = process.env.REDMINE_API_KEY;
  process.env.REDMINE_API_KEY = "server-key";
  try {
    assert.equal((await s.run({ runModel: undefined })).status, "published");
  } finally {
    if (before === undefined) delete process.env.REDMINE_API_KEY; else process.env.REDMINE_API_KEY = before;
  }
  const call = JSON.parse(fs.readFileSync(seen, "utf8"));
  assert.match(call.stdin, /2026-12-16 회의의 주간보고 초안/);
  assert.equal(path.basename(path.dirname(call.cwd)), "auto");
  assert.ok(call.args.includes("--restricted"));
  assert.deepEqual([call.key, call.home], [null, process.env.HOME]);
});

test("what Claude printed before stopping reaches the direct message", async (t) => {
  const s = await setup(t);
  s.config.env.claudeCli = fakeClaude(t, 'console.log("You have hit your limit, resets 6pm"); process.exit(1);').command;
  await assert.rejects(s.run({ runModel: undefined }), { code: "AI_EXIT" });
  assert.match(s.text(), /You have hit your limit, resets 6pm/);
  assert.equal(s.wiki.getRequests().length, 0);
});

test("the model gets file tools only, confined to its folder, and none of the server keys", () => {
  const before = { ...process.env };
  Object.assign(process.env, { REDMINE_API_KEY: "r", NOTION_API_KEY: "n", SLACK_BOT_TOKEN: "s", GITHUB_TOKEN: "g" });
  try {
    const call = modelInvocation("지시", "/tmp/work", { env: { claudeCli: "claude" } });
    const value = (name) => call.args[call.args.indexOf(name) + 1];
    assert.equal(value("--tools"), "Read,Grep,Glob,Write,Edit");
    for (const flag of ["--safe-mode", "--restricted", "--strict-mcp-config", "--no-session-persistence"]) assert.ok(call.args.includes(flag), flag);
    assert.equal(call.args.includes("--add-dir"), false);
    assert.equal(call.cwd, "/tmp/work");
    assert.equal(call.stdin, "지시");
    for (const key of ["REDMINE_API_KEY", "NOTION_API_KEY", "SLACK_BOT_TOKEN", "GITHUB_TOKEN"]) assert.equal(key in call.env, false, key);
    assert.equal(call.env.HOME, process.env.HOME);
  } finally {
    for (const key of ["REDMINE_API_KEY", "NOTION_API_KEY", "SLACK_BOT_TOKEN", "GITHUB_TOKEN"]) {
      if (key in before) process.env[key] = before[key]; else delete process.env[key];
    }
  }
});

test("every step lets a security fix leave out what the source says about the defect", async (t) => {
  const s = await setup(t, { outputs: [GOOD, GOOD], review: "- L4: 원문은 시험 보드에서만 늘렸다." });
  await s.run();
  const [draft, repair] = s.prompts.map(({ prompt }) => prompt);
  const ownPart = repair.slice(repair.indexOf("# 이번에 할 일"));
  assert.match(fs.readFileSync(path.join(__dirname, "../../docs/weekly-report-writing-guide.md"), "utf8"), /^- R30 보안 결함의 내용\./m);
  assert.match(draft, /보안 결함을 고친 줄은 예외다\. [^\n]*R30/);
  assert.match(s.reviews[0], /보안 결함을 고친 줄은 예외다\. [^\n]*빠진 것은 문제로 적지 않는다/);
  assert.match(ownPart, /보안 결함을 고친 줄에는 원문의 조건을 넣지 않는다\. [^\n]*R30/);
});

test("the prompt carries the procedure's writing rules from the document itself", () => {
  const prompt = draftPrompt(DATE, "2026-12-15");
  assert.match(prompt, /초안 줄 번호 \| 값 \| 출처 종류 \| 출처 위치 \| 원문 인용 \| 출처 최종 수정 시각/);
  assert.match(prompt, /직접 계산한 비율은 쓰지 않는다/);
  assert.match(prompt, /본문에 링크나 주소를 쓰지 않는다/);
  assert.match(prompt, /`#`로 시작하는 제목 줄은 프로그램이 붙인 것/);
  assert.doesNotMatch(prompt, /run-weekly-draft-env\.sh/);
  assert.doesNotMatch(prompt, /2026-12-15 기준/);   // 오늘 날짜는 원문에 없어 근거를 댈 수 없다
});

const publishedDocument = (at, title, id) => [
  { type: "assistant", timestamp: at, cwd: "/work/manual", message: { content: [{ type: "tool_use", id, name: "mcp__claude-artifacts__publish_files", input: {} }] } },
  { type: "user", timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: id, content: JSON.stringify({ title, read: "owner", url: `https://claude.ai/artifact/${id}` }) }] } },
].map((entry) => `${JSON.stringify(entry)}\n`).join("");

test("documents published in the period are offered in the message and never linked by the run", async (t) => {
  const s = await setup(t);
  fs.mkdirSync(path.join(s.out, "transcripts", "p"), { recursive: true });
  fs.writeFileSync(path.join(s.out, "transcripts", "p", "a.jsonl"), publishedDocument("2026-12-14T01:00:00Z", "설정 안내", "AAAA1111BBBB") + publishedDocument("2026-12-01T01:00:00Z", "지난 문서", "CCCC2222DDDD"));
  assert.equal((await s.run()).status, "published");
  assert.match(s.text(), /링크할 만한 문서[\s\S]*문서 1 링크해줘[\s\S]*문서 1\. 설정 안내 \(manual, 공유 안 함\)/);
  assert.equal(s.text().includes("지난 문서"), false);
  assert.equal(s.wiki.getPutPayload().wiki_page.text.includes("자료:"), false);
});

test("a failure while looking for documents does not turn a posted draft into a failed one", async (t) => {
  const s = await setup(t);
  fs.mkdirSync(store.weekFile(s.out, DATE, "linkCandidates"), { recursive: true });
  assert.equal((await s.run()).status, "published");
  assert.match(s.text(), /승인 전 초안을 올렸습니다/);
  assert.match(s.text(), /문서 후보를 찾지 못했습니다/);
});

test("a document link written by the model is not posted", async (t) => {
  const linked = { ...GOOD, "draft.md": GOOD["draft.md"] + "    - 자료: [원문](https://docs.example.invalid/a)\n", "evidence.md": `${GOOD["evidence.md"]}| 5 | - | snapshot | rawContent | 전송 재시도를 3회로 늘렸다 | - |\n` };
  const s = await setup(t, { outputs: [linked, linked, linked] });
  await assert.rejects(s.run(), { code: "WEEKLY_AUTO_NOT_READY" });
  assert.match(s.prompts[1].prompt, /WEEKLY_PUBLISH_ADDRESS[^\n]*자료: \[원문\]/);
  assert.equal(s.wiki.getPutPayload(), null);
});

test("a document link written by the model does not shift the line numbers of the other problems", async (t) => {
  const row = (line) => `| ${line} | 3회 | snapshot | rawContent | 전송 재시도를 3회로 늘렸다 | - |\n`;
  const draft = (link) => `${GOOD["draft.md"]}${link}  - 전송 재시도 횟수 3회\n`;
  const outputs = ["    - 자료: [원문](https://docs.example.invalid/a)\n", ""].map((link) => ({ ...GOOD, "draft.md": draft(link) + (link && "#### 설명\n"), "evidence.md": `${TABLE}${row(4)}${row(5)}` }));
  const s = await setup(t, { outputs });
  assert.equal((await s.run()).status, "published");
  assert.match(s.prompts[1].prompt, /WEEKLY_PUBLISH_ADDRESS/);
  assert.match(s.prompts[1].prompt, /L6 점검이 읽지 않는 줄이다/);
  assert.doesNotMatch(s.prompts[1].prompt, /근거 행이 없다/);
});

test("document links in earlier reports are not shown to the model", async (t) => {
  const s = await setup(t);
  fs.mkdirSync(store.weekDir(s.out, "2026-12-09"), { recursive: true });
  fs.writeFileSync(store.weekFile(s.out, "2026-12-09", "final"), `${HEADER}\n\n- 장비 A\n  - 지난 결과\n    - 자료: [지난 문서](https://docs.example.invalid/a)\n`);
  let previous;
  const runModel = async (prompt, cwd) => {
    previous ??= fs.readFileSync(path.join(cwd, "input", "previous", "2026-12-09.md"), "utf8");
    if (/review\.md/.test(prompt)) fs.writeFileSync(path.join(cwd, "review.md"), "없음\n");
    else for (const [name, text] of Object.entries(GOOD)) fs.writeFileSync(path.join(cwd, name), text);
  };
  assert.equal((await s.run({ runModel })).status, "published");
  assert.equal(previous, `${HEADER}\n\n- 장비 A\n  - 지난 결과\n`);
});
