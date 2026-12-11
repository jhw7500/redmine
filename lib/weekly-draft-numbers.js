// 주간 섹션 본문 줄 추출과 수치 토큰 추출 — 채점기와 점검기가 같은 정의를 쓴다.
const VERSION = /(?<![\d.])\d+\.\d+\.\d+(?:\.\d+)?(?![\d.])/g;
const DECIMAL = /(?<![\d.])\d+\.\d+(?![\d.])/g;
const NUMERIC = /\p{Decimal_Number}+(?:[.,:/．，：／－-]\p{Decimal_Number}+)*/gu;

function bodyLines(text) {
  const lines = [];
  const all = String(text).split("\n");
  for (let i = 0; i < all.length; i += 1) {
    const raw = all[i];
    if (raw.startsWith("**검토 필요(자동)**") || raw.startsWith("*작성:")) break;
    const line = raw.trimEnd();
    if (!line || line.startsWith("#### ") || line === "---") continue;
    lines.push({ lineNumber: i + 1, text: line });
  }
  return lines;
}

function versionTokens(text) {
  return new Set(String(text).match(VERSION) || []);
}

function decimalTokens(text) {
  return new Set(String(text).replace(VERSION, " ").match(DECIMAL) || []);
}

function numericTokens(line) {
  return [...new Set(String(line).match(NUMERIC) || [])];
}

module.exports = { bodyLines, versionTokens, decimalTokens, numericTokens };
