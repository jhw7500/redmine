const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const { validateReport } = require("../fact-validator");
const { extractOpenStatusClaims, verifyOpenIssueClaims } = require("../open-issue-verifier");
const { normalizeOpenStatusAsOfClauses } = require("../open-status-normalizer");
const { findOpenStatusOccurrences } = require("../open-status-clauses");

const HEADER = '#### <span style="color:blue">조현우</span>';
const DATE_FACT = { id: "S0001", type: "meeting_date", raw: "2026-10-21" };
const validate = line => validateReport(`${HEADER}\n${line}\n`, `${HEADER}\n${line}\n`, {
  sectionHeader: HEADER, meetingDate: "2026-10-21", reportDepth: 3,
});

const DESCRIPTIONS = [
  "- 재기동 직후 첫 조각 전에는 파일 검사를 보류해 거짓 누락 재시작을 막는다",
  "↳ 목적: 첫 조각 신호가 아직 없고 앱이 `init_cooldown_sec`보다 어리면 그 세션은 판정하지 않는다. 앱이 없을 때와 보류가…",
  "↳ 변경: 다음 셋이 모두 맞으면 0(보류)을 돌려주고 notice",
  "- FSYNC 상태를 펄스 잠금 안에서 기록하고 소유자 전용 보류를 없앤다",
  "#130 설계의 보류 표현 규칙을 더한 것이다.…",
  "원문이 이미 내린 결정을 미완료 표현으로 바꾸지 않고 원문에 없는 미완료·후속 표현을 만들지 않음",
  "재연결할 때 알림 전송을 보류해 중복 통지를 방지한다",
  "재연결 시 알림 전송을 보류해 중복 통지를 방지한다",
  "단일 채널 전용 보류를 제거했다",
  "- 미완료 상태의 임의 생성 방지와 개인 운영 자동화의 ETC 분류 지침 보강",
  "- (2026-10-21 기준 미완료) 상태의 임의 생성 방지와 개인 운영 자동화의 ETC 분류 지침 보강",
  "- 미해결 상태의 임의 생성 방지를 위한 보고서 작성 규칙 보강",
  "- 재기동 직후 첫 녹화 조각이 생성되기 전까지 파일 검사를 보류해 거짓 누락 판정과 불필요한 단계별 복구 방지",
  "- 재기동 직후 첫 녹화 조각이 생성되기 전까지 파일 검사를 (2026-10-21 기준 보류)해 거짓 누락 판정과 불필요한 단계별 복구 방지",
];

test("runtime behavior and writing rules do not assert unfinished work", async t => {
  for (const line of DESCRIPTIONS) {
    await t.test(line, () => {
      assert.deepStrictEqual(validate(line).issues.filter(issue => issue.code.startsWith("open_status_")), []);
      assert.deepStrictEqual(extractOpenStatusClaims(line), []);
      assert.strictEqual(normalizeOpenStatusAsOfClauses(line, DATE_FACT), line);
    });
  }
});

test("ambiguous, planned, and negated status claims still require verification", async t => {
  const claims = [
    "- 파일 검사 보류",
    "- 첫 조각 검사는 보류할 예정",
    "- 향후 FSYNC 소유자 전용 보류를 없앤다",
    "- 내일 FSYNC 소유자 전용 보류를 없앤다",
    "- 다음 주 FSYNC 소유자 전용 보류를 제거한다",
    "- 곧 FSYNC 소유자 전용 보류를 없앤다",
    "- 이번 주 FSYNC 소유자 전용 보류를 없앤다",
    "- 오는 주말 FSYNC 소유자 전용 보류를 없앤다",
    "- 조만간 FSYNC 소유자 전용 보류를 없앤다",
    "- FSYNC 소유자 전용 보류를 나중에 없앤다",
    "- FSYNC 소유자 전용 보류를 없애지 못했다",
    "- FSYNC 보류를 제거했다. 사실이 아니다",
    "- FSYNC 보류를 제거했다(사실 아님)",
    "- FSYNC 소유자 전용 보류 제거가 미완료",
    "- 앱이 없을 때와 보류가…",
    "- 로그를 고쳤다. 앱 배포 보류가…",
    "내일 첫 조각 신호가 아직 없고 앱이 `init_cooldown_sec`보다 어리면 그 세션은 판정하지 않는다. 앱이 없을 때와 보류가…",
    "- 미완료 문구로 현재 상태를 기록했다",
    "- 보고서의 보류 표현 규칙이 미완료다",
    "- `TODO` 표현 규칙을 추가했다",
    "- `FIXME` 문구를 설명했다",
    "- 미완료 상태의 임의 생성 방지 기능 구현",
    "- 재기동 직후 첫 조각 전까지 파일 검사를 보류해 오검출 방지 예정",
  ];
  for (const line of claims) {
    await t.test(line, () => {
      assert.ok(validate(line).issues.some(issue => issue.code === "open_status_without_as_of"));
      assert.ok(extractOpenStatusClaims(line).length > 0);
    });
  }
});

test("release work deferral remains an actual claim through normalization and git verification", () => {
  const line = "- 릴리즈 전까지 수정 작업을 보류해 배포 위험 방지; 장비 검증 미완료";
  assert.deepStrictEqual(findOpenStatusOccurrences(line).map(({ term }) => term), ["보류", "미완료"]);
  assert.ok(validate(line).issues.some(issue => issue.code === "open_status_without_as_of"));
  assert.strictEqual(extractOpenStatusClaims(line).length, 2);
  assert.strictEqual(normalizeOpenStatusAsOfClauses(line, DATE_FACT),
    "- 릴리즈 전까지 수정 작업을 ([[fact:S0001|2026-10-21]] 기준 보류)해 배포 위험 방지; 장비 검증 ([[fact:S0001|2026-10-21]] 기준 미완료)");

  const calls = [];
  const dated = "- 릴리즈 전까지 수정 작업을 (2026-10-21 기준 보류)해 배포 위험 방지";
  const result = verifyOpenIssueClaims(dated, { app: { path: "/repo/app" } }, {
    runGit: (_path, args) => {
      calls.push(args);
      return { ok: true, stdout: "", error: null };
    },
  });
  assert.strictEqual(result.checks.length, 1);
  assert.ok(calls.some(args => args.includes("--since=2026-10-21T00:00:00+09:00")));
});

test("repeated clipped clauses cannot borrow an earlier runtime condition", () => {
  const line = "첫 조각 신호가 아직 없고 앱이 `init_cooldown_sec`보다 어리면 그 세션은 판정하지 않는다. 앱이 없을 때와 보류가…; 앱이 없을 때와 보류가…";
  assert.deepStrictEqual(validate(line).issues.filter(issue => issue.code === "open_status_without_as_of")
    .map(issue => issue.line), ["앱이 없을 때와 보류가…"]);
  assert.strictEqual(extractOpenStatusClaims(line).length, 1);
});

test("descriptive mentions cannot hide an actual claim in the same clause", async t => {
  const claims = [
    `${DESCRIPTIONS[0]} 그리고 실기 검증 미완료`,
    `${DESCRIPTIONS[2]} 그리고 배포 보류`,
    `${DESCRIPTIONS[3]} 하지만 연동 오류 미해결`,
    "보고서의 보류 표현 규칙을 수정했지만 배포 보류",
    `${DESCRIPTIONS[5]} 그리고 코드 FIXME`,
    "- 미완료 상태의 임의 생성 방지 지침은 보강했지만 장비 검증 미완료",
    "- (2026-10-21 기준 미완료) 상태의 임의 생성 방지 규칙 보강, 장비 검증 미완료",
    "- 재기동 직후 첫 조각 전까지 파일 검사를 보류해 오검출 방지; 장비 검증 미완료",
  ];
  for (const line of claims) {
    await t.test(line, () => {
      assert.ok(validate(line).issues.some(issue => issue.code === "open_status_without_as_of"));
      assert.ok(extractOpenStatusClaims(line).length > 0);
    });
  }
});

test("status occurrences preserve independent claims and their original offsets", () => {
  assert.deepStrictEqual(findOpenStatusOccurrences("보류 표현 규칙이 미완료다"), [
    { term: "미완료", start: 10, end: 13 },
  ]);
  assert.deepStrictEqual(findOpenStatusOccurrences("FSYNC 소유자 전용 보류 제거가 미완료"), [
    { term: "보류", start: 13, end: 15 },
    { term: "미완료", start: 20, end: 23 },
  ]);
});

test("date normalization changes actual claims while preserving descriptive mentions", () => {
  const line = "보고서의 보류 표현 규칙을 수정했지만 배포 보류";
  assert.strictEqual(normalizeOpenStatusAsOfClauses(line, DATE_FACT),
    "보고서의 보류 표현 규칙을 수정했지만 배포 ([[fact:S0001|2026-10-21]] 기준 보류)");
});

test("actual dated claims still check titles and code-symbol history", () => {
  const line = "0(보류)을 반환한다; `pending_setting` 조정 (2026-10-21 기준 미완료)";
  const calls = [];
  const result = verifyOpenIssueClaims(line, { app: { path: "/repo/app" } }, {
    runGit: (_path, args) => {
      calls.push(args);
      return { ok: true, stdout: "", error: null };
    },
  });
  assert.strictEqual(result.checks.length, 1);
  assert.strictEqual(result.checks[0].line, "`pending_setting` 조정 (2026-10-21 기준 미완료)");
  assert.ok(calls.some(args => !args.includes("-S")));
  assert.ok(calls.some(args => args.includes("-S") && args.includes("pending_setting")));
});

test("a comparison gate that withholds differing skill drafts is not an open status", () => {
  // 2026-11-04 weekly depth3 blocked on these two source lines (claude-config Issue #225 work).
  for (const line of [
    "- 정본과 다른 live 스킬의 초안을 보류",
    "↳ 목적: live 설치본을 로컬 origin/master의 고정 커밋과 비교해 차이·비교 불가 스킬의 초안을 보류한다. 검사 시점의 STAGED 초안만 공개한다.",
  ]) {
    assert.deepStrictEqual(findOpenStatusOccurrences(line), [], line);
    assert.ok(!validate(line).issues.some(issue => issue.code.startsWith("open_status_")), line);
  }
  // A held draft without the comparison gate, or one planned for later, stays an open status.
  for (const line of [
    "- 스킬의 초안을 보류",
    "- 정본과 다른 스킬의 초안을 다음 주까지 보류",
    "- 정본과 다른 스킬의 초안을 보류했다",
    // Tribunal A-R1-002: comma-continued or condition-bounded holds are real pending items.
    "- 정본과 다른 스킬의 초안을 보류, 재검토 필요",
    "- 비교 후 승인 전까지 A 스킬의 초안을 보류",
  ]) {
    assert.deepStrictEqual(findOpenStatusOccurrences(line).map(({ term }) => term), ["보류"], line);
  }
});

test("a complete node test-runner counter is not an open TODO claim", () => {
  const line = "- node --test lib/__tests__/*.test.js: 전체 1,374개 실행, 통과 1,374, 실패 0, skip 0, cancelled 0, todo 0.;";
  assert.deepStrictEqual(findOpenStatusOccurrences(line), []);
  assert.deepStrictEqual(extractOpenStatusClaims(line), []);
  assert.deepStrictEqual(validate(line).issues.filter(issue => issue.code.startsWith("open_status_")), []);
  assert.strictEqual(normalizeOpenStatusAsOfClauses(line, DATE_FACT), line);
});

test("test-runner context suppresses only its delimited todo counter", () => {
  const counter = "node --test lib/__tests__/*.test.js: 전체 1,374개 실행, 통과 1,374, 실패 0, skip 0, cancelled 0, todo 0.";
  for (const line of [
    "- TODO 0",
    "- TODO0 작업",
    "- FIXME",
    "- `TODO`",
    `- ${counter}; 배포 TODO`,
    "- node --test 검증 완료; 배포 TODO",
    "- xnode --test suite: 전체 1개 실행, 통과 1, 실패 0, skip 0, cancelled 0, todo 0.",
    "- fake-node --test suite: 전체 1개 실행, 통과 1, 실패 0, skip 0, cancelled 0, todo 0.",
  ]) {
    assert.ok(findOpenStatusOccurrences(line).length > 0, line);
    assert.ok(validate(line).issues.some(issue => issue.code === "open_status_without_as_of"), line);
    assert.ok(extractOpenStatusClaims(line).length > 0, line);
  }
});

test("a parser that holds later reference promotion describes behavior, not an open status", () => {
  // 2026-11-18 weekly depth2/depth3 blocked on PR #159's Changes line; PR #157 carries the same shape.
  for (const line of [
    "- 같은 지점부터 기존 미지원 문맥 처리로 이후 참조 승격도 보류한다.",
    "↳ 변경: 펜스 밖 밑줄이면 참조를 철회한다.; 기존 미지원 문맥 처리를 재사용해 이후 참조 승격도 보류한다.",
    // The 2026-11-18 depth3 line: an earlier clause's "이후" is not a plan marker for this clause.
    "↳ 변경: 펜스 밖에서 공백·탭으로 들여쓴 setext 밑줄을 만나면 마지막 빈 줄 이후 기록한 참조를 철회한다.; 같은 지점부터 기존 미지원 문맥 처리로 이후 참조 승격도 보류한다.",
  ]) {
    assert.deepStrictEqual(findOpenStatusOccurrences(line), [], line);
    assert.ok(!validate(line).issues.some(issue => issue.code.startsWith("open_status_")), line);
  }
  // Planned, negated, past, unrelated-object, or bare holds stay open statuses.
  for (const line of [
    "- 참조 승격은 다음 주까지 보류한다",
    "- 향후 참조 승격도 보류한다",
    "- 앞 절은 끝났다.; 다음 배포부터 참조 승격도 보류한다",
    // Only reference promotion is a parser rule; a release or deployment promotion hold is a real status.
    "- 제품의 정식 버전 승격을 보류한다.",
    "- 운영 배포 승격도 보류한다.",
    "- 참조 승격을 보류했다",
    "- 참조 승격 보류",
    "- 참조 승격도 보류, 재검토 필요",
    "- NXP 문의 보류.",
  ]) {
    assert.deepStrictEqual(findOpenStatusOccurrences(line).map(({ term }) => term), ["보류"], line);
  }
});

test("reference promotion remains an open status without the complete parser rule", () => {
  for (const line of [
    "- 참조 승격을 보류한다.",
    "- 기존 미지원 문맥 처리 설명; 참조 승격을 보류한다.",
    "- 릴리즈 전까지 참조 승격을 보류한다.",
    "- 담당자가 승인할 때까지 참조 번호 승격을 보류한다.",
    "- 승인 전에는 기존 미지원 문맥 처리로 이후 참조 승격도 보류한다.",
    "- 다음 주 작업 (보류 여부 검토; 기존 미지원 문맥 처리로 이후 참조 승격도 보류한다.)",
  ]) {
    const lastHold = line.lastIndexOf("보류");
    assert.ok(findOpenStatusOccurrences(line).some(occurrence => occurrence.start === lastHold), line);
    assert.ok(validate(line).issues.some(issue => issue.code === "open_status_without_as_of"), line);
    assert.ok(extractOpenStatusClaims(line).length > 0, line);
    assert.ok(normalizeOpenStatusAsOfClauses(line, DATE_FACT).includes("기준 보류"), line);
  }
});

test("reference promotion description keeps an adjacent real hold visible", () => {
  const description = "↳ 변경: 기존 미지원 문맥 처리를 재사용해 이후 참조 번호 승격을 보류한다.";
  assert.deepStrictEqual(findOpenStatusOccurrences(description), []);
  assert.deepStrictEqual(extractOpenStatusClaims(description), []);
  assert.strictEqual(normalizeOpenStatusAsOfClauses(description, DATE_FACT), description);

  for (const hold of ["NXP 문의 보류", "승인 전까지 참조 승격을 보류한다"]) {
    const line = description + " " + hold + ".";
    assert.deepStrictEqual(findOpenStatusOccurrences(line), [
      { term: "보류", start: line.lastIndexOf("보류"), end: line.lastIndexOf("보류") + 2 },
    ]);
    assert.ok(validate(line).issues.some(issue => issue.code === "open_status_without_as_of"
      && issue.line === hold));
  }
});

test("the December 2 descriptions of report validation do not assert a hold", () => {
  const descriptions = [
    "- 동작 설명의 보류 오탐을 막고 실제 보류를 검출한다",
    "↳ 목적: 참조 승격을 보류하도록 이미 구현한 동작을 설명하는 문장이 주간보고를 막지 않도록 보류 예외 범위를 정리한다",
    "승인이나 릴리스를 기다리는 실제 보류에는 기준일 검증이 적용된다",
    "↳ 변경: 기존 미지원 문맥 처리 동작을 설명하는 절에 보류 예외를 적용한다.",
    "승인 또는 릴리스 조건이 붙은 실제 보류와 같은 줄에 이어진 별개의 보류를 검출한다",
  ];
  for (const description of descriptions) {
    assert.deepStrictEqual(findOpenStatusOccurrences(description), [], description);
    assert.ok(findOpenStatusOccurrences(description, { ignoreReportValidationDescriptions: false }).length, description);
    assert.strictEqual(normalizeOpenStatusAsOfClauses(description, DATE_FACT), description);
    assert.ok(!validate(description).issues.some(issue => issue.code.startsWith("open_status_")), description);
    for (const hold of ["승인 전까지 장비 설치를 보류한다", "다음 주 릴리스를 보류할 예정이다"]) {
      const combined = description + "; " + hold;
      assert.deepStrictEqual(
        validate(combined).issues.filter(issue => issue.code === "open_status_without_as_of").map(issue => issue.line),
        [hold],
        combined
      );
    }
  }
});
