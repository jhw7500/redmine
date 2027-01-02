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

// 기존 페이지에 이어 쓴 내용(#269). p1은 옛 글까지 읽었고 p2는 옛 글을 읽지 못했다.
const updated = {
  rawContent: "- [Notion] 녹화 시험 통과 기록 (기존 페이지에 추가)\n  ↳ 출처 요약: 2026-01-06 추가: 8시간 녹화 통과",
  skippedPageUpdates: [{ db: "knowledgeBase", pageId: "p9", title: "빠진 페이지의 긴 제목", reason: "읽지 못했다" }],
  sources: { notion: { data: [
    { pageId: "p1", title: "녹화 시험 통과 기록 (기존 페이지에 추가)", summary: "2026-01-06 추가: 8시간 녹화 통과", date: "2026-01-06",
      existingPage: { createdAt: "2025-12-01T20:00:00.000Z", changedText: "### 2026-01-06 보강 — 8시간 녹화 통과\n\n세 번 모두 끊기지 않았다." } },
    { pageId: "p2", title: "옛 글을 못 읽은 기록 (기존 페이지에 추가)", date: "2026-01-06", existingPage: { createdAt: "2025-12-01T20:00:00.000Z", changedText: "재시험을 마쳤다." } },
    { pageId: "p3", title: "새 글", date: "2026-01-06" },
  ] } },
};
const OLD_TEXT = "시험 장비는 보드 A이고 버전은 1.2.3이다. 1시간 녹화에서 두 번 끊겼다.";
const readUpdated = () => readPages(updated, {
  fetchPage: async (id) => `${id} 본문`,
  fetchEarlier: async (id) => { if (id === "p2") throw Object.assign(new Error("x"), { status: 503 }); return OLD_TEXT; },
});

test("an older page is handed over in two parts, and a missing old part does not drop the new one", async () => {
  const files = new Map(sourceFiles(updated, await readUpdated()).map((f) => [f.name, f.text]));
  const [, added, earlier] = files.get("notion-p1.md").split(/^# \[/m);
  assert.match(files.get("notion-p1.md"), /^# Notion 페이지 p1 \(기존 페이지, 2025-12-02 생성\)\n/);
  assert.match(added, /^이번 구간에 추가되거나 고친 내용\]\n[\s\S]*세 번 모두 끊기지 않았다\./);
  assert.ok(!added.includes(OLD_TEXT));
  assert.match(earlier, /^구간 전에 쓴 내용\] 이것만으로는 쓰지 않는다/);
  assert.ok(earlier.includes(OLD_TEXT));
  assert.match(files.get("notion-p2.md"), /재시험을 마쳤다\.[\s\S]*\(읽지 못했다\)/);
  assert.equal(files.get("notion-p3.md"), "# Notion 페이지 p3\n\np3 본문\n");
  assert.match(files.get("notion.md"), /녹화 시험 통과 기록 \(기존 페이지에 추가\)[\s\S]*본문 파일: notion-p1\.md/);
});

test("old text that looks like a credential is withheld while the addition stays", async () => {
  const pages = await readPages(updated, { fetchPage: async () => "본문", fetchEarlier: async () => "숨길 글",
    assertSafe: (text) => { if (text === "숨길 글") throw Object.assign(new Error("x"), { code: "COMMIT_BODY_CREDENTIAL_DETECTED" }); } });
  assert.deepEqual(pages.get("p1"), { ...updated.sources.notion.data[0].existingPage, earlierText: null });
});

test("a line backed only by what the page said before, or by its title, is refused", async () => {
  const pages = await readUpdated();
  const row = (type, quote, line = 2) => `| ${line} | - | ${type} | 위치 | ${quote} | - |\n`;
  const found = (...rows) => unverifiedQuotes(HEAD + rows.join(""), updated, pages);
  const old = row("notion", "1시간 녹화에서 두 번 끊겼다.");
  for (const [name, rows] of Object.entries({
    "옛 글": [old],
    "옛 글과 노트 날짜": [old, row("snapshot", "2026-01-06")],
    "표시가 붙은 제목": [row("snapshot", "녹화 시험 통과 기록 (기존 페이지에 추가)")],
    "표시를 뺀 제목": [row("snapshot", "녹화 시험 통과 기록")],
    "빠진 페이지의 제목": [row("snapshot", "빠진 페이지의 긴 제목")],
    "다른 줄의 이번 근거": [old, row("notion", "세 번 모두 끊기지 않았다.", 3)],
  })) {
    const problems = found(...rows);
    assert.deepEqual(problems.map((p) => p.lines), [[2]], name);
    assert.match(problems[0].reason, /이번에 바뀐 내용의 근거가 없다/, name);
  }
  assert.match(found(row("snapshot", "1시간 녹화에서 두 번 끊겼다."))[0].reason, /원문에 없다/);
});

test("an old line carried along with a nested addition is not this week's evidence by itself", async () => {
  const existingPage = { createdAt: "2025-12-01T20:00:00.000Z", changedText: [
    "- 재부팅 원인은 아직 모른다 (구간 전에 쓴 줄)", "  - 장비 B에서 다시 시험했다", "| 시험 항목 | 측정한 값 (구간 전에 쓴 줄) |", "| --- | --- |", "| 연속 녹화 | 8시간 통과 |",
  ].join("\n\n") };
  const nested = { rawContent: "", sources: { notion: { data: [{ pageId: "p1", title: "시험 (기존 페이지에 추가)", date: "2026-01-06", existingPage }] } } };
  const pages = await readPages(nested, { fetchEarlier: async () => "- 재부팅 원인은 아직 모른다" });
  for (const type of ["notion", "snapshot"]) {
    const found = (...quotes) => unverifiedQuotes(HEAD + quotes.map((quote) => `| 2 | - | ${type} | 위치 | ${quote} | - |\n`).join(""), nested, pages);
    for (const quote of ["재부팅 원인은 아직 모른다", "재부팅 원인은 아직 모른다 (구간 전에 쓴 줄)", "시험 항목 \\| 측정한 값"]) {
      assert.match(found(quote)[0]?.reason || "", /이번에 바뀐 내용의 근거가 없다/, `${type}: ${quote}`);
      assert.deepEqual(found(quote, "장비 B에서 다시 시험했다"), [], `${type}: ${quote}`);
    }
    assert.deepEqual(found("연속 녹화 \\| 8시간 통과"), [], type);
  }
});

test("the same old text may name the version or device of a line that this week's text backs", async () => {
  const pages = await readUpdated();
  const row = (type, quote, line = 2) => `| ${line} | - | ${type} | 위치 | ${quote} | - |\n`;
  const old = row("notion", "시험 장비는 보드 A이고 버전은 1.2.3이다.");
  for (const rows of [
    [old, row("notion", "세 번 모두 끊기지 않았다.")],
    [old, row("snapshot", "세 번 모두 끊기지 않았다.")],
    [old, row("snapshot", "2026-01-06 추가: 8시간 녹화 통과")],
    [row("notion", "세 번 모두 끊기지 않았다. … 버전은 1.2.3이다.")],
  ]) assert.deepEqual(unverifiedQuotes(HEAD + rows.join(""), updated, pages), []);
});

test("a line whose only quote is a date still passes when no older page is involved", () => {
  const evidence = `${HEAD}| 2 | 2026-01-05 | snapshot | 위치 | 2026-01-05T01:00:00Z | - |\n`;
  assert.deepEqual(unverifiedQuotes(evidence, snapshot, pages), []);
});
