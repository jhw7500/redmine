const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { sourceFiles, readPages, unverifiedQuotes, unreadTableLines, linesWithoutEvidence, uncheckedDraftLines } = require("../weekly-draft-auto-input");

const snapshot = {
  status: "sealed",
  rawContent: "- 장비 A 전송 개선\n  - 재시도 추가",
  sources: {
    git: { changeEvidence: { records: [
      { repository: "alpha", number: 7, mergedAt: "2026-01-05T01:00:00Z",
        pullRequest: { title: "feat: 재시도", url: "https://example.invalid/pull/7", rawBody: "### Why\n전송이 3회 끊겼다." },
        issues: [{ number: 5, title: "끊김", rawBody: "현장에서 끊긴다." }, { number: 6, title: "본문 없음" }],
        coveredCommits: [{ hash: "abcdef1234", subject: "fix: 대기", rawBody: "대기 시간을 늘렸다." }] },
      { repository: "beta", commit: { hash: "1234567890", subject: "feat: 설치", contract: { fields: { Why: "설정이 지워졌다." } } } },
    ] } },
    notion: { data: [
      { pageId: "page-1", title: "측정 결과", summary: "지연 20 ms", date: "2026-01-05", url: "https://example.invalid/page-1", tags: ["측정"] },
      { pageId: "page-2", title: "읽지 못한 노트", summary: "", date: "2026-01-06" },
    ] },
    session: { data: [{ title: "작업 요약", date: "2026-01-05", summary: "정리", items: ["재시도 시험"] }] },
  },
};
const pages = new Map([["page-1", "# 표\n평균 지연은 20 ms였다."]]);

test("sourceFiles keeps every source text verbatim under its snapshot location", () => {
  const files = new Map(sourceFiles(snapshot, pages).map((f) => [f.name, f.text]));
  assert.deepEqual([...files.keys()].sort(), ["alpha.md", "beta.md", "notion-page-1.md", "notion.md", "session.md", "summary.md"]);
  assert.ok(files.get("summary.md").includes(snapshot.rawContent));
  const alpha = files.get("alpha.md");
  assert.match(alpha, /sources\.git\.changeEvidence\.records\[0\]\.pullRequest\.rawBody/);
  assert.match(alpha, /sources\.git\.changeEvidence\.records\[0\]\.issues\[0\]\.rawBody/);
  assert.match(alpha, /sources\.git\.changeEvidence\.records\[0\]\.coveredCommits\[0\]\.rawBody/);
  for (const text of ["### Why\n전송이 3회 끊겼다.", "현장에서 끊긴다.", "대기 시간을 늘렸다.", "본문 없음", "2026-01-05T01:00:00Z"]) assert.ok(alpha.includes(text), text);
  // 기준일도 근거 인용이 있어야 하므로 날짜마다 위치를 함께 적는다.
  assert.ok(alpha.includes("2026-01-05T01:00:00Z (위치: sources.git.changeEvidence.records[0].mergedAt)"));
  assert.ok(files.get("notion.md").includes("2026-01-05 (위치: sources.notion.data[0].date)"));
  assert.match(files.get("beta.md"), /sources\.git\.changeEvidence\.records\[1\]\.commit/);
  assert.ok(files.get("beta.md").includes("설정이 지워졌다."));
  assert.match(files.get("notion.md"), /sources\.notion\.data\[0\].*측정 결과/);
  assert.match(files.get("notion.md"), /notion-page-1\.md/);
  assert.match(files.get("notion.md"), /읽지 못한 노트[\s\S]*본문을 읽지 못했다/);
  assert.ok(files.get("notion-page-1.md").includes("평균 지연은 20 ms였다."));
  assert.ok(files.get("session.md").includes("재시도 시험"));
});

test("sourceFiles offers a readable body that missed the contract, with its own location", () => {
  const records = [
    { repository: "alpha", number: 8, pullRequest: { title: "fix: 하나", visibleBody: "예전 형식의 설명" },
      issues: [{ number: 9, title: "둘", visibleBody: "예전 형식의 이슈" }], coveredCommits: [{ subject: "fix: 셋", visibleBody: "참조가 없는 커밋" }] },
    { repository: "alpha", commit: { hash: "abc", subject: "fix: 넷", contract: { findings: ["commit-reference"] }, visibleBody: "PR 없는 커밋" } },
  ];
  const [, { text }] = sourceFiles({ sources: { git: { changeEvidence: { records } } } }, new Map());
  const at = "### 위치: sources.git.changeEvidence.records";
  for (const block of [
    `${at}[0].pullRequest.visibleBody\n예전 형식의 설명\n`,
    `${at}[0].issues[0].visibleBody — #9 둘\n예전 형식의 이슈\n`,
    `${at}[0].coveredCommits[0].visibleBody — fix: 셋\n참조가 없는 커밋\n`,
    `${at}[1].commit.visibleBody\nPR 없는 커밋\n`,
  ]) assert.ok(text.includes(block), block);
  assert.ok(!text.includes("(본문 없음)"));
});

test("sourceFiles copes with a snapshot that lacks a source", () => {
  assert.deepEqual(sourceFiles({ rawContent: "- 하나" }, new Map()).map((f) => f.name), ["summary.md"]);
});

test("sourceFiles never lets a repository or page name leave the folder", () => {
  const odd = { rawContent: "", sources: {
    git: { changeEvidence: { records: [{ repository: "../x/y", pullRequest: { title: "t", rawBody: "b" } }] } },
    notion: { data: [{ pageId: "../../p", title: "t" }] } } };
  for (const { name } of sourceFiles(odd, new Map([["../../p", "본문"]]))) assert.match(name, /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.md$/);
});

test("readPages skips a page that fails or looks like it holds a credential", async () => {
  const asked = [];
  const result = await readPages({ sources: { notion: { data: [{ pageId: "ok" }, { pageId: "gone" }, { pageId: "secret" }, { pageId: "ok" }, { title: "번호 없음" }] } } }, {
    fetchPage: async (id) => {
      asked.push(id);
      if (id === "gone") throw Object.assign(new Error("HTTP 404: 비공개 내용"), { status: 404 });
      return `${id} 본문`;
    },
    assertSafe: (text) => { if (text.startsWith("secret")) throw Object.assign(new Error("x"), { code: "COMMIT_BODY_CREDENTIAL_DETECTED" }); },
  });
  assert.deepEqual(asked, ["ok", "gone", "secret"]);
  assert.deepEqual([...result], [["ok", "ok 본문"]]);
});

const HEAD = "| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |\n|---|---|---|---|---|---|\n";

test("unverifiedQuotes accepts only quotes that stand in the snapshot or a page that was read", () => {
  const row = (line, type, quote) => `| ${line} | - | ${type} | 위치 | ${quote} | - |\n`;
  const evidence = HEAD
    + row(2, "snapshot", "전송이 3회 끊겼다.")
    + row(3, "notion", "평균 지연은 20 ms였다.")
    + row(4, "snapshot", "없는 문장을 인용했다")
    + row(5, "notion", "평균 지연은 90 ms였다.")
    + row(6, "git", "대기 시간을 늘렸다.")
    + row(7, "notion", "");
  const found = unverifiedQuotes(evidence, snapshot, pages);
  assert.deepEqual(found.map((f) => f.lines), [[4], [5], [6], [7]]);
  assert.match(found[2].reason, /snapshot.*notion/);
});

test("unverifiedQuotes refuses a piece cut out of a longer number or word", () => {
  const source = new Map([["p", "버전 1.0.0.15에서 지연은 199 ms, 배율은 3.5배, 구간은 2026-12-15였다."]]);
  const refused = (quote, text = source) => unverifiedQuotes(`${HEAD}| 2 | - | notion | 위치 | ${quote} | - |\n`, snapshot, text).length === 1;
  for (const cut of ["지연은 … 99 ms, 배율은", "버전 1.0.0.1", "0.0.15에서 지연은", "지연은 199 m", "배율은 … 5배, 구간은", "199 ms, 배율은 3", "구간은 2026-12-1", "6-12-15였다."]) assert.equal(refused(cut), true, cut);
  for (const whole of ["버전 1.0.0.15에서 … 199 ms", "배율은 3.5배", "구간은 2026-12-15", "지연은 199"]) assert.equal(refused(whole), false, whole);
  assert.equal(refused("99 ms였고", new Map([["p", "처음은 199 ms였고 다음은 99 ms였고"]])), false);
});

test("unverifiedQuotes compares every piece of a joined quote, however short", () => {
  const row = (line, quote) => `| ${line} | - | notion | 위치 | ${quote} | - |\n`;
  const found = unverifiedQuotes(HEAD + row(2, "평균 지연은 … 20 ms") + row(3, "평균 지연은 20 ms였다. … 99 ms") + row(4, "평균 지연은 20 ms였다. ... 없음"), snapshot, pages);
  assert.deepEqual(found.map((f) => f.lines), [[3], [4]]);
  assert.match(found[0].reason, /99 ms/);
});

test("linesWithoutEvidence reports detail lines but not the headings above them", () => {
  const draft = "#### 작성자\n- 장비 A\n  - 전송 재시도 추가\n  - 대기 시간 조정\n- 단독 항목\n";
  const evidence = `${HEAD}| 3 | - | snapshot | 위치 | 전송이 3회 끊겼다. | - |\n`;
  assert.deepEqual(linesWithoutEvidence(draft, evidence).map((l) => l.lineNumber), [4, 5]);
});

test("linesWithoutEvidence treats only the first two levels as headings", () => {
  const draft = "#### 작성자\n- 제품\n    - 묶음\n        - 끊김을 고쳤다\n            - 3회 확인\n";
  const evidence = `${HEAD}| 5 | 3회 | snapshot | 위치 | 전송이 3회 끊겼다. | - |\n`;
  assert.deepEqual(linesWithoutEvidence(draft, evidence).map((l) => l.lineNumber), [4]);
});

test("unreadTableLines finds every row whose quote was never compared", () => {
  const row = (quote) => `| 3 | - | snapshot | 위치 | ${quote} | - |\n`;
  const good = HEAD + row("값은 a \\| b 이다");
  assert.deepEqual(unreadTableLines(`# 근거\n\n${good}`), []);
  const lines = (evidence) => unreadTableLines(evidence).map((l) => l.fileLine);
  assert.deepEqual(lines(good + row("a | b")), [4]);                                          // 칸 수가 어긋난 행
  assert.deepEqual(lines(HEAD.replace("초안 줄 번호", "초안 줄번호") + row("인용")), [1, 3]);   // 머리글이 다른 표
  assert.deepEqual(lines(`${good}\n${row("인용")}`), [5]);                                     // 표 중간의 빈 줄
  assert.deepEqual(lines(`${good}${row("인용").slice(2)}`), [4]);                              // 앞 막대가 없는 행
});

test("uncheckedDraftLines finds text that the number and evidence checks never read", () => {
  const header = "#### 작성자";
  assert.deepEqual(uncheckedDraftLines(`${header}\n\n- 장비 A\n  - 전송 개선\n\n---\n`, header), []);
  const lines = (draft) => uncheckedDraftLines(draft, header).map((l) => l.lineNumber);
  assert.deepEqual(lines(`${header}\n- 장비 A\n**검토 필요(자동)**\n- 지연 99 ms\n`), [3, 4]);
  assert.deepEqual(lines(`${header}\n- 장비 A\n*작성: 이름*\n- 지연 99 ms\n`), [3, 4]);
  assert.deepEqual(lines(`${header}\n- 장비 A\n#### 지연 99 ms\n- 장비 B\n`), [3]);
});
