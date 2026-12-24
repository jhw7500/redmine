const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { FORBIDDEN, scoreSections, renderScore } = require("../weekly-draft-score");

const TARGET = [
  '#### <span style="color:blue">조현우</span>',
  "",
  "- PIM",
  "  - <u>sample-app 1.2.3.4 릴리스에서 시작 시간을 12.5초에서 7.5초로 단축</u>",
  "    - 보드 실기 확인 (2026-01-06 기준 미실시)",
  "  - 측정 비교(장비 3대, 약 30초 평균)",
  "    - 초당 30건 처리에서 60.5% → 30.2%, 약 50% 감소",
  "- ETC",
  "  - 도구 v2.30 배포",
  "",
  "*작성: Codex 2026-01-06 17:31 | 승인: hwjo 2026-01-06 17:31*",
  "",
  "---",
  "",
].join("\n");
const CANDIDATE = [
  '#### <span style="color:blue">조현우</span>',
  "",
  "- PIM",
  "  - sample-app 1.2.3.4 릴리스와 드라이버 2.0.1 반영",
  "    - 시작 시간 7.5초, 응답 지연 12.25 ms",
  "  - 참고: https://example.invalid/x, PR #12, 커밋 abc1234, `code`",
  "- ETC",
  "  - 도구 v2.30 배포",
  "",
  "**검토 필요(자동)**",
  "- 이 줄은 본문이 아니다 99.9",
  "",
].join("\n");

test("scoreSections matches the reference scorer on a small pair", () => {
  const result = scoreSections(TARGET, CANDIDATE, ["드라이버 2.0.1 과 7.5초\n"]);
  assert.deepEqual(result.lines, { target: 7, candidate: 6 });
  assert.deepEqual(result.versions, { matched: 1, total: 1, candidateOnly: ["2.0.1"] });
  assert.deepEqual(result.decimals, { matched: 2, total: 5, candidateOnly: ["12.25"] });
  assert.deepEqual(result.unsupported, { count: 3, total: 5, tokens: ["1.2.3.4", "12.25", "2.30"] });
  assert.deepEqual(result.underlined, { target: 1, candidate: 0 });
  assert.deepEqual(result.tooLong, { target: 0, candidate: 0 });
  assert.deepEqual(result.forbidden, [
    { name: "URL", target: 0, candidate: 1 },
    { name: "원천 태그 [Notion]/[CC]", target: 0, candidate: 0 },
    { name: "이슈·PR 번호", target: 0, candidate: 1 },
    { name: "커밋 해시", target: 0, candidate: 1 },
    { name: "코드 표기(백틱)", target: 0, candidate: 1 },
    { name: "근거 줄(↳)", target: 0, candidate: 0 },
  ]);
  assert.equal(result.sameLines, 3);
  assert.equal(scoreSections(TARGET, CANDIDATE).unsupported, null);
});

test("forbidden patterns treat Korean letters as word characters like the reference scorer", () => {
  const by = (name) => FORBIDDEN.find((f) => f.name === name).pattern;
  const hits = (name, samples) => samples.filter((s) => by(name).test(s));
  assert.deepEqual(hits("이슈·PR 번호", ["작업#12", "참고 #12 건", "PR 281", "PR#7", "&#39;", "#12345"]),
    ["참고 #12 건", "PR 281", "PR#7"]);
  assert.deepEqual(hits("커밋 해시", ["커밋abc1234로", "커밋 abc1234 로", "1234567", "deadbeefcafe", "abcdefg1234567", "2026120"]),
    ["커밋 abc1234 로", "deadbeefcafe"]);
});

test("renderScore prints the counts in a fixed layout", () => {
  const text = renderScore(scoreSections(TARGET, CANDIDATE, ["드라이버 2.0.1 과 7.5초\n"]));
  for (const line of [
    "- 본문 줄 수: 최종본 7 / 후보 6",
    "- 버전 재현: 1/1 (후보에만 있는 버전 1: 2.0.1)",
    "- 소수 수치 재현: 2/5",
    "- 후보에만 있는 소수 수치: 1 (12.25)",
    "- 근거 파일에 없는 후보 수치: 3/5 (1.2.3.4, 12.25, 2.30)",
    "  - 이슈·PR 번호: 0 / 1",
    "- 글자 그대로 같은 줄: 3",
  ]) assert.ok(text.split("\n").includes(line), line);
});
