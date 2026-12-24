const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { prepareNumericEvidence } = require("../weekly-draft-publish-evidence");

const HEADER = [
  "| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |",
  "|---|---|---|---|---|---|",
];
const unmark = (text) => text.replace(/ \(수치 확인 필요\)/g, "");

test("prepareNumericEvidence lists missing, misdirected and unquoted numeric evidence without source text", () => {
  const draft = ["#### 제목", "", "- 처리량 １２.５건", "- 비율 ３/４", "- 결과 7건"].join("\n");
  const evidence = [...HEADER,
    "| 5 | ３/４ | notion | 비공개 노트 | 외부 원문 SECRET ３/４ | |",
    "| 5 | 7건 | notion | 비공개 노트 | 실제 결과 6건 SECRET | |",
  ].join("\n");
  const { reviewLines } = prepareNumericEvidence(draft, evidence, null);
  assert.deepEqual(reviewLines, [
    "초안 L3 수치 １２.５: 근거표에서 확인되지 않음",
    "초안 L4 수치 ３/４: 근거표가 다른 초안 줄을 가리킴",
    "근거표 L4 수치 7: 원문 인용에서 확인되지 않음",
  ]);
  assert.equal(reviewLines.join("\n").includes("SECRET"), false);
});

test("prepareNumericEvidence reports every number when the evidence table is absent", () => {
  const draft = [
    "#### 제목", "", "- 지연 12.5초, 전각 ３회",
    "*작성: Codex 2026-12-12 01:00 | 승인: 없음*", "- 서명 뒤 본문 8건",
    "**검토 필요(자동)**", "- 오래된 검토 꼬리말 99건",
  ].join("\n");
  const result = prepareNumericEvidence(draft, "", null);
  assert.deepEqual(result.reviewLines, [
    "초안 L3 수치 12.5: 근거표에서 확인되지 않음",
    "초안 L3 수치 ３: 근거표에서 확인되지 않음",
    "초안 L5 수치 8: 근거표에서 확인되지 않음",
  ]);
  assert.match(result.draftContent, /- 지연 12\.5초, 전각 ３회 \(수치 확인 필요\)/);
  assert.match(result.draftContent, /- 서명 뒤 본문 8건 \(수치 확인 필요\)/);
  assert.doesNotMatch(result.draftContent, /오래된 검토 꼬리말 99건 \(수치 확인 필요\)/);
});

test("prepareNumericEvidence has no advisory when exact original numeric tokens have evidence", () => {
  const draft = "#### 제목\n\n- 지연 １２.５초, 성공 ３/４\n";
  const evidence = [...HEADER,
    "| 3 | １２.５초, ３/４ | notion | 노트 | 지연 １２.５초, 성공 ３/４ | |",
  ].join("\n");
  const result = prepareNumericEvidence(draft, evidence, null);
  assert.equal(result.draftContent, draft);
  assert.deepEqual(result.reviewLines, []);
});

test("prepareNumericEvidence expands a labeled date only from one verified snapshot date", () => {
  const draft = "#### 제목\n\n- 장비 확인일 12/02, 성공 비율 3/4\n";
  const evidence = [...HEADER,
    "| 3 | 12/02, 3/4 | snapshot | rawContent 줄 1 | 장비 확인일은 2026-12-02, 성공 비율은 3/4 | |",
  ].join("\n");
  const result = prepareNumericEvidence(draft, evidence, { rawContent: "장비 확인일은 2026-12-02, 성공 비율은 3/4" });
  assert.equal(result.draftContent, "#### 제목\n\n- 장비 확인일 2026-12-02, 성공 비율 3/4\n");
  assert.deepEqual(result.reviewLines, []);
});

test("prepareNumericEvidence leaves ratios and unverified or ambiguous dates for review", () => {
  const evidence = [...HEADER,
    "| 3 | 12/02, 3/4 | snapshot | rawContent 줄 1 | 2025-12-02 또는 2026-12-02, 비율 3/4 | |",
  ].join("\n");
  const draft = "#### 제목\n\n- 확인일 12/02, 비율 3/4\n";
  const ambiguous = prepareNumericEvidence(draft, evidence, { rawContent: "2025-12-02 또는 2026-12-02, 비율 3/4" });
  assert.equal(unmark(ambiguous.draftContent), draft);
  assert.match(ambiguous.draftContent, /비율 3\/4 \(수치 확인 필요\)/);
  assert.deepEqual(ambiguous.reviewLines, ["근거표 L3 수치 12/02: 원문 인용에서 확인되지 않음"]);
  const absent = prepareNumericEvidence(draft, evidence, null);
  assert.equal(unmark(absent.draftContent), draft);
});

test("prepareNumericEvidence rejects conflicting, invalid, unrelated and embedded dates", () => {
  const cases = [
    {
      draft: "#### 제목\n\n- 확인일 12/02\n",
      rows: [
        "| 3 | 12/02 | snapshot | a | 확인일은 2026-12-02 | |",
        "| 3 | 12/02 | snapshot | b | 확인일은 2025-12-02 | |",
      ],
      snapshot: { rawContent: "확인일은 2026-12-02 확인일은 2025-12-02" },
    },
    {
      draft: "#### 제목\n\n- 확인일 02/30\n",
      rows: ["| 3 | 02/30 | snapshot | a | 확인일은 2026-02-30 | |"],
      snapshot: { rawContent: "확인일은 2026-02-30" },
    },
    {
      draft: "#### 제목\n\n- 확인일 12/02\n",
      rows: ["| 3 | 12/02 | snapshot | a | 출시일은 2026-12-02 | |"],
      snapshot: { rawContent: "출시일은 2026-12-02" },
    },
    {
      draft: "#### 제목\n\n- 확인일 12/02\n",
      rows: ["| 3 | 다른 값 7 | snapshot | a | 확인일은 2026-12-02 | |"],
      snapshot: { rawContent: "확인일은 2026-12-02" },
    },
    {
      draft: "#### 제목\n\n- 확인일 1/2.5\n",
      rows: ["| 3 | 1/2.5 | snapshot | a | 확인일은 2026-01-02 | |"],
      snapshot: { rawContent: "확인일은 2026-01-02" },
    },
    {
      draft: "#### 제목\n\n- 확인일 12/02abc\n",
      rows: ["| 3 | 12/02 | snapshot | a | 확인일은 2026-12-02 | |"],
      snapshot: { rawContent: "확인일은 2026-12-02" },
    },
  ];
  for (const item of cases) {
    const evidence = [...HEADER, ...item.rows].join("\n");
    assert.equal(unmark(prepareNumericEvidence(item.draft, evidence, item.snapshot).draftContent), item.draft);
  }
});

test("prepareNumericEvidence repairs one unambiguous numeric transcription and rejects unsafe variants", () => {
  const draft = "#### 제목\n\n- 응답 지연 12.5초\n";
  const evidence = [...HEADER,
    "| 3 | 12.5초 | snapshot | rawContent 줄 1 | 응답 지연 13.5초 | |",
  ].join("\n");
  const repaired = prepareNumericEvidence(draft, evidence, { rawContent: "응답 지연 13.5초" });
  assert.equal(repaired.draftContent, "#### 제목\n\n- 응답 지연 13.5초\n");
  assert.deepEqual(repaired.reviewLines, []);

  for (const unsafe of [
    { draft: "#### 제목\n\n- 성공 비율 12.5%\n", quote: "성공 비율 13.5%", value: "12.5%" },
    { draft, quote: "출시 속도 13.5초", value: "12.5초" },
    { draft, quote: "응답 지연 13.5초", value: "다른 값 9초" },
  ]) {
    const unsafeEvidence = [...HEADER, `| 3 | ${unsafe.value} | snapshot | rawContent 줄 1 | ${unsafe.quote} | |`].join("\n");
    assert.equal(unmark(prepareNumericEvidence(unsafe.draft, unsafeEvidence, { rawContent: unsafe.quote }).draftContent), unsafe.draft);
  }
  const repeatedDraft = "#### 제목\n\n- 응답 지연 12.5초, 재측정 12.5초\n";
  const repeatedEvidence = [...HEADER,
    "| 3 | 12.5초 | snapshot | rawContent 줄 1 | 응답 지연 13.5초, 재측정 13.5초 | |",
  ].join("\n");
  assert.equal(unmark(prepareNumericEvidence(repeatedDraft, repeatedEvidence,
    { rawContent: "응답 지연 13.5초, 재측정 13.5초" }).draftContent), repeatedDraft);
  const conflictingEvidence = [...HEADER,
    "| 3 | 12.5초 | snapshot | rawContent 줄 1 | 응답 지연 13.5초 | |",
    "| 3 | 12.5초 | snapshot | rawContent 줄 2 | 응답 지연 14.5초 | |",
  ].join("\n");
  assert.equal(unmark(prepareNumericEvidence(draft, conflictingEvidence,
    { rawContent: "응답 지연 13.5초 응답 지연 14.5초" }).draftContent), draft);
});

test("prepareNumericEvidence advises weak or missing snapshot quotes only for draft values", () => {
  const draft = "#### 제목\n\n- 결과 7건\n";
  const weakEvidence = [...HEADER,
    "| 3 | 7건 | snapshot | rawContent 줄 1 | 7 | |",
    "| 3 | 99건 | snapshot | rawContent 줄 2 | 다른 값 99건 | |",
  ].join("\n");
  assert.deepEqual(prepareNumericEvidence(draft, weakEvidence, { rawContent: "다른 값 99건" }).reviewLines, [
    "근거표 L3 수치 7: 스냅샷 인용이 없거나 짧음",
  ]);
  const missingEvidence = [...HEADER,
    "| 3 | 7건 | snapshot | rawContent 줄 1 | 실제 결과 7건 | |",
  ].join("\n");
  assert.deepEqual(prepareNumericEvidence(draft, missingEvidence, { rawContent: "실제 결과 8건" }).reviewLines, [
    "근거표 L3 수치 7: 스냅샷 원문에서 인용을 확인하지 못함",
  ]);
});

test("fullwidth punctuation preserves whole evidence tokens and keeps ratios out of measurement repair", () => {
  for (const [value, quote, expected] of [
    ["１２．５", "측정 １２건, 지연 ５초", false],
    ["１２．５", "원문 측정값 １２．５", true],
    ["３／４", "원문 측정값 ５／６", false],
  ]) {
    const draft = `#### 제목\n\n- 원문 측정값 ${value}\n`;
    const evidence = [...HEADER, `| 3 | ${value} | snapshot | 측정 | ${quote} | |`].join("\n");
    const result = prepareNumericEvidence(draft, evidence, { rawContent: quote });
    assert.equal(unmark(result.draftContent), draft);
    assert.deepEqual(result.reviewLines, expected ? [] : [`근거표 L3 수치 ${value}: 원문 인용에서 확인되지 않음`]);
  }
});
