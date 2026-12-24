const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { checkDraft, summarizeCheck, renderCheck, runCheck } = require("../weekly-draft-check");

const DRAFT = [
  '#### <span style="color:blue">조현우</span>',                                  // 1
  "",                                                                               // 2
  "- PIM",                                                                          // 3
  "  - <u>sample-app 1.2.0에서 시작 시간을 12.5초에서 7.5초로 단축</u>",            // 4
  "    - 4대에서 초당 30건 확인 (2026-01-06 기준 미실시)",                          // 5
  "  - 참고 PR #12 내용을 정리했다.",                                               // 6
  "- ETC",                                                                          // 7
  "  - 도구 v2.30 배포",                                                            // 8
  "  - " + "가".repeat(101),                                                        // 9
  "",
].join("\n");
const EVIDENCE = [
  "# 초안 수치 근거표",
  "",
  "| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |",
  "|---|---|---|---|---|---|",
  "| 4 | 1.2.0 | snapshot | rawContent 줄 2 | sample-app 1.2.0 릴리스 | |",
  "| 4 | 12.5초 → 7.5초 | snapshot | rawContent 줄 3 | 시작 시간 12.5초 … 7.5초로 줄었다 | |",
  "| 9 | 4대에서 초당 30건 | notion | 측정 노트 §1 | 4대에서 초당 30건 \\| 정상 | 2026-01-05 10:00 KST |",
  "| 5 | 2026-01-06 기준 미실시 | snapshot | rawContent 줄 9 | 이 문장은 스냅샷에 없다 | |",
  "| 깨진 행 | 값만 있음 |",
  "",
  "## 수치가 없는 줄",
  "",
  "| 초안 줄 번호 | 내용 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |",
  "|---|---|---|---|---|---|",
  "| 8 | 도구 배포 | snapshot | rawContent 줄 4 | 도구를 배포했다 | |",
  "",
].join("\n");
const SNAPSHOT = { rawContent: "#### 머리\n- sample-app 1.2.0 릴리스\n- 시작 시간 12.5초 에서   7.5초로 줄었다\n- 도구를 배포했다", sources: { notion: { data: [{ title: "측정 노트" }] } } };
const PREVIOUS = '#### <span style="color:blue">조현우</span>\n\n- PIM\n  - 지난주 항목\n- ETC\n  - 도구 v2.30 배포\n';

test("checkDraft separates numbers without evidence from numbers whose evidence points at another line", () => {
  const result = checkDraft({ draft: DRAFT, evidence: EVIDENCE, snapshot: SNAPSHOT, previousFinal: PREVIOUS });
  assert.deepEqual(result.numbers.map((n) => [n.lineNumber, n.token, n.status]), [
    [5, "4", "other_line"], [5, "30", "other_line"], [6, "12", "missing"], [8, "2.30", "missing"],
  ]);
  assert.deepEqual(result.evidence, { found: true, rows: 5, unparsed: 1 });
});

test("checkDraft checks snapshot quotes by fragment and counts what it could not check", () => {
  const { quotes } = checkDraft({ draft: DRAFT, evidence: EVIDENCE, snapshot: SNAPSHOT, previousFinal: PREVIOUS });
  assert.equal(quotes.snapshotAvailable, true);
  assert.equal(quotes.checked, 4);
  assert.equal(quotes.notChecked, 1);
  assert.deepEqual(quotes.missing.map((m) => m.fragment), ["이 문장은 스냅샷에 없다"]);
  assert.equal(quotes.missing[0].fileLine, 8);
});

test("checkDraft reports guide violations and lines repeated from last week", () => {
  const result = checkDraft({ draft: DRAFT, evidence: EVIDENCE, snapshot: SNAPSHOT, previousFinal: PREVIOUS });
  assert.deepEqual(result.guide.map((g) => [g.lineNumber, g.rule]), [[6, "이슈·PR 번호"], [6, "어미"], [9, "100자 초과"]]);
  assert.deepEqual(result.sameAsLastWeek.map((s) => s.lineNumber), [8]);
  assert.deepEqual(summarizeCheck(result), {
    numbersWithoutEvidence: 2, numbersOnOtherLine: 2, snapshotQuotesMissing: 1, snapshotQuotesChecked: 4, snapshotQuotesWeak: 0, valuesNotInQuote: 1,
    quotesNotChecked: 1, guideViolations: 3, sameAsLastWeek: 1, evidenceRowsUnparsed: 1,
  });
});

test("checkDraft without a snapshot, a previous final or an evidence table says so instead of passing", () => {
  const result = checkDraft({ draft: DRAFT, evidence: "근거표가 없는 글", snapshot: null, previousFinal: null });
  assert.equal(result.evidence.found, false);
  assert.equal(result.numbers.length, 8);
  assert.ok(result.numbers.every((n) => n.status === "missing"));
  assert.deepEqual(result.quotes, { snapshotAvailable: false, checked: 0, notChecked: 0, missing: [] });
  assert.equal(result.previousFinalAvailable, false);
  const text = renderCheck(result, "2026-12-16");
  for (const phrase of ["근거표를 찾지 못했다", "스냅샷이 없어 대조하지 않았다", "이전 최종본이 없어 비교하지 않았다"]) assert.ok(text.includes(phrase), phrase);
  const withTable = checkDraft({ draft: DRAFT, evidence: EVIDENCE, snapshot: null, previousFinal: null });
  assert.deepEqual(withTable.quotes, { snapshotAvailable: false, checked: 0, notChecked: 5, missing: [] });
});

test("renderCheck places the notice below the title and marks empty finding sections", () => {
  const result = checkDraft({ draft: "", evidence: "", snapshot: SNAPSHOT, previousFinal: PREVIOUS });
  const [header, ...sections] = renderCheck(result, "2026-12-16").trimEnd().split("\n\n");
  assert.equal(header, "# 점검 결과 (2026-12-16)\n표시만 한다. 초안은 바꾸지 않는다.");
  for (const heading of [
    "근거표에 없는 수치: 0", "다른 줄에만 근거가 있는 수치: 0", "스냅샷 인용: 대조 0행, 불일치 0",
    "인용이 없거나 짧은 스냅샷 행: 0", "값이 인용에 없는 근거 행: 0", "작성 기준 위반: 0",
    "지난주 최종본과 같은 줄: 0",
  ]) assert.ok(sections.includes(`## ${heading}\n- 없음`), heading);
  assert.ok(sections.includes("## 근거표: 행 0, 읽지 못한 행 0\n- 근거표를 찾지 못했다"));
});

test("renderCheck lists each finding with its line number", () => {
  const text = renderCheck(checkDraft({ draft: DRAFT, evidence: EVIDENCE, snapshot: SNAPSHOT, previousFinal: PREVIOUS }), "2026-12-16");
  for (const line of [
    "# 점검 결과 (2026-12-16)",
    "## 근거표에 없는 수치: 2",
    "- L6 `12` — - 참고 PR #12 내용을 정리했다.",
    "## 다른 줄에만 근거가 있는 수치: 2",
    "## 스냅샷 인용: 대조 4행, 불일치 1",
    "- 근거표 8행: 이 문장은 스냅샷에 없다",
    "- 대조하지 않은 행: 1 (notion·git 등 스냅샷 밖 출처)",
    "## 작성 기준 위반: 3",
    "- L6 [어미] - 참고 PR #12 내용을 정리했다.",
    "## 지난주 최종본과 같은 줄: 1",
    "## 근거표: 행 5, 읽지 못한 행 1",
  ]) assert.ok(text.split("\n").includes(line), line);
});

const WEAK_SNAPSHOT = { rawContent: "- 샘플 도구 처리량이 7.5건으로 늘었다\n- 별도 항목" };
const WEAK_HEADER = ["| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |", "|---|---|---|---|---|---|"];
const weakCheck = (draftLines, rows) => {
  const result = checkDraft({
    draft: ["#### 제목", "", ...draftLines, ""].join("\n"),
    evidence: [...WEAK_HEADER, ...rows, ""].join("\n"),
    snapshot: WEAK_SNAPSHOT,
    previousFinal: null,
  });
  return { result, summary: summarizeCheck(result), text: renderCheck(result, "2026-12-16") };
};

test("a snapshot row with an empty quote is listed apart and is not counted as compared", () => {
  const { summary, text } = weakCheck(["- 샘플 도구 개선"], ["| 3 | 샘플 도구 개선 | snapshot | rawContent 줄 1 | | |"]);
  assert.equal(summary.snapshotQuotesWeak, 1);
  assert.equal(summary.snapshotQuotesChecked, 0);
  const lines = text.split("\n");
  assert.ok(lines.includes("## 스냅샷 인용: 대조 0행, 불일치 0"));
  assert.ok(lines.includes("## 인용이 없거나 짧은 스냅샷 행: 1"));
  assert.ok(lines.includes("- 근거표 L3 초안 L3 — (빈 인용)"));
});

test("a snapshot row whose quote is only a short fragment is listed apart", () => {
  const { summary, text } = weakCheck(["- 샘플 도구 개선"], ["| 3 | 샘플 도구 개선 | snapshot | rawContent 줄 1 | 가나다 | |"]);
  assert.equal(summary.snapshotQuotesWeak, 1);
  assert.equal(summary.snapshotQuotesChecked, 0);
  assert.equal(summary.snapshotQuotesMissing, 0);
  const lines = text.split("\n");
  assert.ok(lines.includes("## 인용이 없거나 짧은 스냅샷 행: 1"));
  assert.ok(lines.includes("- 근거표 L3 초안 L3 — 가나다"));
});

test("a value whose number is not in the row quote is flagged for any source kind, by whole token", () => {
  const { summary, text } = weakCheck(
    ["- 샘플 도구 처리량 7.6건", "- 샘플 도구 12건 처리"],
    [
      "| 3 | 7.6건 | snapshot | rawContent 줄 1 | 샘플 도구 처리량이 7.5건으로 늘었다 | |",
      "| 4 | 1건 | notion | 노트 §1 | 샘플 도구 12건 처리 | |",
    ],
  );
  assert.equal(summary.valuesNotInQuote, 2);
  const lines = text.split("\n");
  assert.ok(lines.includes("## 값이 인용에 없는 근거 행: 2"));
  assert.ok(lines.includes("- 근거표 L3 초안 L3 `7.6` — 샘플 도구 처리량이 7.5건으로 늘었다"));
  assert.ok(lines.includes("- 근거표 L4 초안 L4 `1` — 샘플 도구 12건 처리"));
  assert.equal(summary.snapshotQuotesWeak, 0);
});

test("quote checks ignore modification timestamps and require literal date and ratio tokens", () => {
  const { result } = weakCheck(
    ["- 지연 12.5초", "- 확인일 12/02", "- 성공 비율 3/4", "- 확인일 2026-12-02", "- 성공 비율 3/4"],
    [
      "| 3 | 12.5초 | notion | 측정 노트 | 지연 12.5초 | 2026-12-02 15:00 |",
      "| 4 | 12/02 | notion | 측정 노트 | 2026-12-02 확인 | 12/02 |",
      "| 5 | 3/4 | notion | 측정 노트 | 2026-03-04 확인 | |",
      "| 6 | 2026-12-02 | notion | 측정 노트 | 2026-12-02 확인 | |",
      "| 7 | 3/4 | notion | 측정 노트 | 성공 비율 3/4 | |",
    ],
  );
  assert.deepEqual(result.valuesNotInQuote.map(({ fileLine, token }) => [fileLine, token]), [
    [4, "12/02"], [5, "3/4"],
  ]);
});

test("runCheck writes check.md, the record summary and the index without touching the draft", (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-check-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const put = (date, key, text) => { fs.mkdirSync(store.weekDir(out, date), { recursive: true }); fs.writeFileSync(store.weekFile(out, date, key), text); };
  assert.throws(() => runCheck(out, "2026-12-16"), { code: "WEEKLY_DRAFT_MISSING" });
  put("2026-12-09", "final", PREVIOUS);
  put("2026-12-16", "draft", DRAFT);
  put("2026-12-16", "evidence", EVIDENCE);
  put("2026-12-16", "snapshot", JSON.stringify(SNAPSHOT));
  const { checkPath } = runCheck(out, "2026-12-16", { now: () => new Date("2026-12-15T05:02:00.000Z") });
  assert.equal(checkPath, store.weekFile(out, "2026-12-16", "check"));
  assert.ok(fs.readFileSync(checkPath, "utf8").startsWith("# 점검 결과 (2026-12-16)"));
  assert.equal(fs.readFileSync(store.weekFile(out, "2026-12-16", "draft"), "utf8"), DRAFT);
  const record = store.readRecord(out, "2026-12-16");
  assert.equal(record.checkedAt, "2026-12-15T05:02:00.000Z");
  assert.equal(record.check.numbersWithoutEvidence, 2);
  assert.match(fs.readFileSync(path.join(out, "weekly", "INDEX.md"), "utf8"), /근거 없음 2 · 인용 불일치 1 · 기준 위반 3 · 인용 없음\/짧음 0 · 값이 인용에 없음 1/);
});

const F9_SNAPSHOT = { rawContent: "- 처리 시간 40.5초에서 20.1초로 줄었다" };
const f9Check = (valueCell, quote, draftText) => {
  const result = checkDraft({
    draft: ["#### 제목", "", draftText, ""].join("\n"),
    evidence: [...WEAK_HEADER, `| 3 | ${valueCell} | snapshot | rawContent 줄 1 | ${quote} | |`, ""].join("\n"),
    snapshot: F9_SNAPSHOT,
    previousFinal: null,
  });
  return { result, summary: summarizeCheck(result) };
};

test("a number that sits only in a dropped short fragment does not count as being in the compared quote", () => {
  const { result, summary } = f9Check("40.5초 → 15.3초", "처리 시간 40.5초 … 15.3초", "  - 처리 시간 40.5초에서 15.3초로 단축");
  assert.deepEqual(result.valuesNotInQuote.map((v) => [v.fileLine, v.token]), [[3, "15.3"]]);
  assert.equal(summary.valuesNotInQuote, 1);
  assert.equal(summary.snapshotQuotesChecked, 1);
  assert.equal(summary.snapshotQuotesMissing, 0);
});

test("a true value whose fragments are both long enough and present is not flagged", () => {
  const { summary } = f9Check("40.5초 → 20.1초", "처리 시간 40.5초에서 … 20.1초로 줄었다", "  - 처리 시간 40.5초에서 20.1초로 단축");
  assert.equal(summary.valuesNotInQuote, 0);
  assert.equal(summary.snapshotQuotesMissing, 0);
  assert.equal(summary.snapshotQuotesChecked, 1);
});

test("runCheck throws WEEKLY_SNAPSHOT_INVALID for an unreadable snapshot before writing anything", (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-check-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const date = "2026-12-16";
  fs.mkdirSync(store.weekDir(out, date), { recursive: true });
  const draftPath = store.weekFile(out, date, "draft");
  const originalDraft = Buffer.from(DRAFT);
  fs.writeFileSync(draftPath, originalDraft);
  for (const raw of ['{"rawContent": "x"', "null", "[]", '"text"', "7"]) {
    fs.writeFileSync(store.weekFile(out, date, "snapshot"), raw);
    assert.throws(() => runCheck(out, date), (error) => {
      assert.equal(error.code, "WEEKLY_SNAPSHOT_INVALID", raw);
      assert.ok(error.message.includes(store.weekFile(out, date, "snapshot")));
      assert.ok(error.cause instanceof Error);
      return true;
    }, raw);
    assert.deepEqual(fs.readFileSync(draftPath), originalDraft, raw);
    assert.equal(fs.existsSync(store.weekFile(out, date, "check")), false, raw);
    assert.equal(store.readRecord(out, date), null, raw);
    assert.equal(fs.existsSync(path.join(out, "weekly", "INDEX.md")), false, raw);
  }
});

test("runCheck compares with the last presented final when the snapshot covers a skipped meeting", (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-check-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const put = (date, key, text) => {
    fs.mkdirSync(store.weekDir(out, date), { recursive: true });
    fs.writeFileSync(store.weekFile(out, date, key), text);
  };
  const line = (text) => `#### <span style="color:blue">조현우</span>\n\n- PIM\n  - ${text}\n`;
  put("2026-12-02", "final", line("발표한 항목"));
  put("2026-12-09", "final", line("건너뛴 회의의 항목"));
  put("2026-12-16", "draft", `${line("건너뛴 회의의 항목")}  - 발표한 항목\n`);
  put("2026-12-16", "snapshot", JSON.stringify({ rawContent: "" }));
  const same = (fromMeeting) => {
    store.updateRecord(out, "2026-12-16", { fromMeeting });
    return runCheck(out, "2026-12-16").result.sameAsLastWeek.map(({ text }) => text.trim());
  };
  assert.deepEqual(same("2026-12-09"), ["- 발표한 항목"]);
  for (const usual of ["2026-12-16", undefined]) assert.deepEqual(same(usual), ["- 건너뛴 회의의 항목"], usual);
});

test("a document link changes neither the findings nor the line numbers the evidence table uses", () => {
  const lines = DRAFT.split("\n");
  lines.splice(3, 0, "    - 자료: [측정표 12.5 보류](https://files.example.invalid/a/2026)");
  const given = { evidence: EVIDENCE, snapshot: SNAPSHOT, previousFinal: PREVIOUS };
  assert.deepEqual(checkDraft({ draft: lines.join("\n"), ...given }), checkDraft({ draft: DRAFT, ...given }));
});
