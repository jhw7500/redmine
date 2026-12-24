const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { bodyLines, versionTokens, decimalTokens, numericTokens } = require("../weekly-draft-numbers");

const SECTION = [
  '#### <span style="color:blue">조현우</span>',
  "",
  "- PIM",
  "  - <u>sample-app 1.2.3.4 릴리스에서 시작 시간을 12.5초에서 7.5초로 단축</u>",
  "    - 보드 실기 확인 (2026-01-06 기준 미실시)   ",
  "- ETC",
  "",
  "*작성: Codex 2026-01-06 17:31 | 승인: hwjo 2026-01-06 17:31*",
  "",
  "---",
  "- 서명 뒤의 줄은 본문이 아니다",
].join("\n");

test("bodyLines keeps file line numbers, trims the right side and stops at the signature", () => {
  assert.deepEqual(bodyLines(SECTION), [
    { lineNumber: 3, text: "- PIM" },
    { lineNumber: 4, text: "  - <u>sample-app 1.2.3.4 릴리스에서 시작 시간을 12.5초에서 7.5초로 단축</u>" },
    { lineNumber: 5, text: "    - 보드 실기 확인 (2026-01-06 기준 미실시)" },
    { lineNumber: 6, text: "- ETC" },
  ]);
  assert.deepEqual(bodyLines("- A\n**검토 필요(자동)**\n- B").map((l) => l.text), ["- A"]);
  assert.deepEqual(bodyLines("- A\n---\n- B").map((l) => l.text), ["- A", "- B"]);
});

test("versionTokens and decimalTokens follow the reference scorer", () => {
  const text = "sample-app 9.8.7.6, 1.25~2.75%, 12.34.5.p678.901, 60.5% → 30.2%, v2.30, 2026-01-06, 0.4.2(01-05)";
  assert.deepEqual([...versionTokens(text)].sort(), ["0.4.2", "9.8.7.6"]);
  assert.deepEqual([...decimalTokens(text)].sort(), ["1.25", "2.30", "2.75", "30.2", "60.5", "678.901"]);
});

test("numericTokens returns every digit-bearing token once, in order", () => {
  assert.deepEqual(numericTokens("    - 보드 실기 확인 (2026-01-06 기준 미실시)"), ["2026-01-06"]);
  assert.deepEqual(numericTokens("초당 30건 처리에서 60.5% → 30.2%, 약 50% 감소"), ["30", "60.5", "30.2", "50"]);
  assert.deepEqual(numericTokens("1.25~2.75%, 640×360, 1,024 kbps, 06:05~07:05"), ["1.25", "2.75", "640", "360", "1,024", "06:05", "07:05"]);
  assert.deepEqual(numericTokens("H.265와 AB93, 12X3456, 12.34.5.p678.901, v2.30"), ["265", "93", "12", "3456", "12.34.5", "678.901", "2.30"]);
  assert.deepEqual(numericTokens("01-06. 끝"), ["01-06"]);
  assert.deepEqual(numericTokens("4채널 4채널"), ["4"]);
  assert.deepEqual(numericTokens("전각 １２.５초, 비율 ３/４와 아라비아어 ١٢"), ["１２.５", "３/４", "١٢"]);
  assert.deepEqual(numericTokens("１２．５초 ３／４ １，０００건 １５：３０ １２－０２"),
    ["１２．５", "３／４", "１，０００", "１５：３０", "１２－０２"]);
  assert.deepEqual(numericTokens("숫자 없음"), []);
});
