// 최종 섹션 대비 후보 섹션 채점 — 기계적 지표만. 항목 포함 여부는 읽어서 판단한다.
const { bodyLines, versionTokens, decimalTokens } = require("./weekly-draft-numbers");

// Python의 \w, \b는 한글을 단어 글자로 보므로 유니코드 속성으로 맞춘다.
const WORD = "\\p{L}\\p{N}_";
const FORBIDDEN = [
  { name: "URL", pattern: /https?:\/\//u },
  { name: "원천 태그 [Notion]/[CC]", pattern: /\[(Notion|CC|automation)\]/u },
  { name: "이슈·PR 번호", pattern: new RegExp(`(?<![${WORD}&])#\\d{1,4}(?![${WORD}])|(?<![${WORD}])PR\\s*#?\\d+`, "u") },
  { name: "커밋 해시", pattern: new RegExp(`(?<![${WORD}])[0-9a-f]{7,40}(?![${WORD}])(?<![0-9]{7})`, "u") },
  { name: "코드 표기(백틱)", pattern: /`/u },
  { name: "근거 줄(↳)", pattern: /↳/u },
];

const MAX_LINE_LENGTH = 120;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasToken(token, haystack) {
  return new RegExp(`(?<![\\d.])${escapeRegExp(token)}(?![\\d])(?!\\.\\d)`).test(haystack);
}

function tokensOf(lines) {
  const text = lines.join("\n");
  return { versions: versionTokens(text), decimals: decimalTokens(text) };
}

function sorted(set) {
  return [...set].sort();
}

function countWhere(lines, predicate) {
  return lines.filter(predicate).length;
}

function scoreSections(targetText, candidateText, sourceTexts) {
  const target = bodyLines(targetText).map((l) => l.text);
  const candidate = bodyLines(candidateText).map((l) => l.text);
  const t = tokensOf(target);
  const c = tokensOf(candidate);
  const both = (a, b) => new Set([...a].filter((x) => b.has(x)));
  const only = (a, b) => new Set([...a].filter((x) => !b.has(x)));

  let unsupported = null;
  if (sourceTexts) {
    const haystack = sourceTexts.join("");
    const all = new Set([...c.decimals, ...c.versions]);
    const missing = sorted(all).filter((tok) => !hasToken(tok, haystack));
    unsupported = { count: missing.length, total: all.size, tokens: missing };
  }

  const isUnderlined = (l) => l.includes("<u>");
  const isTooLong = (l) => [...l.trim()].length > MAX_LINE_LENGTH;
  const targetSet = new Set(target);

  return {
    lines: { target: target.length, candidate: candidate.length },
    versions: { matched: both(t.versions, c.versions).size, total: t.versions.size, candidateOnly: sorted(only(c.versions, t.versions)) },
    decimals: { matched: both(t.decimals, c.decimals).size, total: t.decimals.size, candidateOnly: sorted(only(c.decimals, t.decimals)) },
    unsupported,
    underlined: { target: countWhere(target, isUnderlined), candidate: countWhere(candidate, isUnderlined) },
    tooLong: { target: countWhere(target, isTooLong), candidate: countWhere(candidate, isTooLong) },
    forbidden: FORBIDDEN.map(({ name, pattern }) => ({
      name,
      target: countWhere(target, (l) => pattern.test(l)),
      candidate: countWhere(candidate, (l) => pattern.test(l)),
    })),
    sameLines: new Set(candidate.filter((l) => targetSet.has(l))).size,
  };
}

function renderScore(result) {
  const lines = ["# 채점 결과", ""];
  lines.push(`- 본문 줄 수: 최종본 ${result.lines.target} / 후보 ${result.lines.candidate}`);
  const v = result.versions;
  const vOnly = v.candidateOnly.length ? `: ${v.candidateOnly.join(", ")}` : "";
  lines.push(`- 버전 재현: ${v.matched}/${v.total} (후보에만 있는 버전 ${v.candidateOnly.length}${vOnly})`);
  const d = result.decimals;
  lines.push(`- 소수 수치 재현: ${d.matched}/${d.total}`);
  const dOnly = d.candidateOnly.length ? ` (${d.candidateOnly.join(", ")})` : "";
  lines.push(`- 후보에만 있는 소수 수치: ${d.candidateOnly.length}${dOnly}`);
  if (result.unsupported) {
    const u = result.unsupported;
    const uList = u.tokens.length ? ` (${u.tokens.join(", ")})` : "";
    lines.push(`- 근거 파일에 없는 후보 수치: ${u.count}/${u.total}${uList}`);
  }
  lines.push(`- 밑줄 줄 수: 최종본 ${result.underlined.target} / 후보 ${result.underlined.candidate}`);
  lines.push(`- ${MAX_LINE_LENGTH}자 초과 줄: 최종본 ${result.tooLong.target} / 후보 ${result.tooLong.candidate}`);
  lines.push("- 금지 요소가 있는 줄 (최종본 / 후보)");
  for (const f of result.forbidden) lines.push(`  - ${f.name}: ${f.target} / ${f.candidate}`);
  lines.push(`- 글자 그대로 같은 줄: ${result.sameLines}`);
  return `${lines.join("\n")}\n`;
}

module.exports = { FORBIDDEN, scoreSections, renderScore };
