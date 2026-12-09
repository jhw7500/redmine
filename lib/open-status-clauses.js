const OPENING_DELIMITERS = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);

const REFERENCE_PROMOTION_DESCRIPTION = /^(?:[-*+]\s+)?(?:↳\s*(?:목적|변경|검증|원인|수정)\s*:\s*)?(?:같은\s+지점부터\s+)?기존\s+미지원\s+문맥\s+처리(?:로|를\s+재사용해)\s+(?:이후\s+)?참조\s*(?:번호\s*)?승격(?:도|을|를)\s+보류한다$/;

const REPORT_VALIDATION_DESCRIPTIONS = [
  /^(?:동작|검증 규칙)\s+설명의\s+보류\s+오탐을\s+(?:막고|줄이고)\s+실제\s+보류를\s+(?:검출|판별)한다$/,
  /^참조\s*(?:번호\s*)?승격을\s+보류하도록\s+이미\s+구현한\s+동작을\s+설명하는\s+문장이\s+주간보고를\s+막지\s+않도록\s+보류\s+예외\s+범위를\s+(?:정리|조정)한다$/,
  /^승인이나\s+릴리스를\s+기다리는\s+실제\s+보류에는\s+기준일\s+검증이\s+적용된다$/,
  /^기존\s+미지원\s+문맥\s+처리\s+동작을\s+설명하는\s+절에\s+보류\s+예외를\s+적용한다$/,
  /^승인\s+또는\s+릴리스\s+조건이\s+붙은\s+실제\s+보류와\s+같은\s+줄에\s+이어진\s+별개의\s+보류를\s+(?:검출|판별)한다$/,
];

function backtickRunLength(source, cursor) {
  let end = cursor;
  while (source[end] === "`") end += 1;
  return end - cursor;
}

function previousNonEscapeCharacter(source, cursor) {
  let previous = cursor - 1;
  while (source[previous] === "\\") previous -= 1;
  return source[previous] || "";
}

function hasClosingBacktickRun(source, cursor, runLength) {
  const closing = "`".repeat(runLength);
  let next = source.indexOf(closing, cursor + runLength);
  while (next !== -1) {
    let escapes = 0;
    for (let index = next - 1; source[index] === "\\"; index -= 1) escapes += 1;
    if (escapes % 2 === 0) return true;
    next = source.indexOf(closing, next + runLength);
  }
  return false;
}

function hasMatchingClosingDelimiter(source, cursor, opening, closing) {
  let depth = 1;
  let codeFenceLength = 0;
  for (let next = cursor + 1; next < source.length; next += 1) {
    const character = source[next];
    if (character === "\\" && source[next + 1] === "`") {
      next += 1;
      continue;
    }
    if (character === "`") {
      const runLength = backtickRunLength(source, next);
      if (codeFenceLength === 0 && hasClosingBacktickRun(source, next, runLength)) {
        codeFenceLength = runLength;
      } else if (codeFenceLength > 0 && runLength >= codeFenceLength) {
        codeFenceLength = 0;
      }
      next += runLength - 1;
      continue;
    }
    if (codeFenceLength > 0) continue;
    if (character === opening) depth += 1;
    if (character === closing && --depth === 0) return true;
  }
  return false;
}

function isTopLevelSeparator(source, cursor) {
  const character = source[cursor];
  const before = previousNonEscapeCharacter(source, cursor);
  const after = source[cursor + 1] || "";
  if (character === ",") return !(/\d/.test(before) && /\d/.test(after));
  if (character === ";" || character === "|") return true;
  if (character === "/") return /\s/.test(before) && /\s/.test(after);
  if (character === "." || character === "!" || character === "?") {
    return before === ")" || after === "" || /\s/.test(after);
  }
  return false;
}

function splitOpenStatusClauseSpans(line) {
  const source = String(line);
  const clauses = [];
  const closingDelimiters = [];
  let codeFenceLength = 0;
  let clauseStart = 0;

  const appendClause = (end) => {
    const raw = source.slice(clauseStart, end);
    const text = raw.trim();
    if (text) {
      const start = clauseStart + raw.length - raw.trimStart().length;
      clauses.push({ text, start, end: start + text.length });
    }
  };

  for (let cursor = 0; cursor < source.length; cursor += 1) {
    const character = source[cursor];
    if (character === "\\" && source[cursor + 1] === "`") {
      cursor += 1;
      continue;
    }
    if (character === "`") {
      const runLength = backtickRunLength(source, cursor);
      if (codeFenceLength === 0 && hasClosingBacktickRun(source, cursor, runLength)) {
        codeFenceLength = runLength;
      } else if (codeFenceLength > 0 && runLength >= codeFenceLength) {
        codeFenceLength = 0;
      }
      cursor += runLength - 1;
      continue;
    }
    if (codeFenceLength > 0) continue;

    if (OPENING_DELIMITERS.has(character)) {
      const closing = OPENING_DELIMITERS.get(character);
      if (hasMatchingClosingDelimiter(source, cursor, character, closing)) {
        closingDelimiters.push(closing);
      }
      continue;
    }
    if (closingDelimiters.at(-1) === character) {
      closingDelimiters.pop();
      continue;
    }
    if (closingDelimiters.length > 0 || !isTopLevelSeparator(source, cursor)) continue;

    appendClause(cursor);
    clauseStart = cursor + 1;
  }

  appendClause(source.length);
  return clauses;
}

function splitOpenStatusClauses(line) {
  return splitOpenStatusClauseSpans(line).map(clause => clause.text);
}

function isDescriptiveStatus(term, before, after, contextBefore, ignoreReportValidationDescriptions) {
  // TODO/FIXME remain claims even inside code or descriptions of writing rules.
  if (/^(?:TODO|FIXME)$/i.test(term)) return false;
  if (/^(?:·후속)?\s*(?:표현|문구|용어)\s*(?:규칙|기준|원칙|(?:으로|로)\s*바꾸지\s*않|(?:을|를)\s*만들지\s*않)/.test(after)) return true;
  if (/^\)?\s*상태의\s*임의\s*생성\s*방지[^.!?;\n]*(?:지침|규칙)/.test(after)) return true;
  if (term !== "보류") return false;

  // Limit descriptions to the clause containing this occurrence so adjacent holds still count.
  const clause = splitOpenStatusClauseSpans(before + term + after)
    .find(({ start, end }) => start <= before.length && before.length < end);
  if (clause) {
    if (/^한다(?=\s*(?:[.;]|$))/.test(after) && REFERENCE_PROMOTION_DESCRIPTION.test(clause.text)) return true;
    const statement = clause.text
      .replace(/^(?:[-*+]\s+)?(?:↳\s*(?:목적|변경|검증|원인|수정)\s*:\s*)?/, "")
      .replace(/[.!?]$/, "");
    if (ignoreReportValidationDescriptions && REPORT_VALIDATION_DESCRIPTIONS.some(pattern => pattern.test(statement))) return true;
  }

  if (/(?:\d+|\[\[fact:[A-Z]\d{4}\|\d+\]\])\s*\($/.test(before)
    && /^\)\s*(?:을|를)?\s*(?:돌려주|반환|리턴)/.test(after)) return true;

  const planned = /향후|추후|예정|계획|해야|하려|내일|내주|내달|내년|다음|차주|차기|차후|이후|후에|나중|앞으로|조만간|머지않아|이따|언젠가|곧|오는|이번\s*(?:주|달|월|분기|해)|할\s*것|겠/.test(before + after);
  if (!planned && !/않|못|아니|아님|아닌|아닐|아닙/.test(after)
    && /^(?:를|을)\s*(?:없앤다|없앴다|제거했다|제거한다)(?=\s|[.(#]|$)/.test(after)) return true;

  // A gate that withholds skill drafts differing from the canonical copy describes its own
  // behavior (`정본과 다른 … 스킬의 초안을 보류한다`); the draft is not unfinished work. The
  // comparison qualifier must govern the draft directly and the sentence must end at 보류(한다),
  // so comma-continued or condition-bounded holds stay open.
  if (!planned && /(?:정본과\s*다른(?:\s+[^\s.!?;,]+)?|비교\s*불가)\s+스킬의\s*초안을\s*$/.test(before)
    && /^(?:한다)?(?=\s*(?:[.!?]|$))/.test(after)) return true;

  const runtimeControl = /재기동\s*직후[^.!?;\n]*?첫\s*(?:녹화\s*)?조각[^.!?;\n]*?(?:전에는|전까지)\s*파일\s*검사를?\s*(?:\([^\n)]*기준\s*)?$/.test(before)
    || /재연결(?:할\s*때|\s*시)[^.!?;\n]*?알림\s*전송을?\s*(?:\([^\n)]*기준\s*)?$/.test(before);
  if (!planned && runtimeControl
    && /^\)?(?:해|하여)\s+[^.!?;\n]*?(?:(?:막는다|방지한다)(?![가-힣])|방지(?=\s*(?:[.!?;,]|$)))/.test(after)) return true;

  // A clipped noun reference is only descriptive when the same visible line
  // already states the complete runtime condition and its result.
  return !planned && /앱이\s*없을\s*때와\s*$/.test(before)
    && /^가(?:…|\.{3})(?=\s*(?:;|$))/.test(after)
    && /첫\s*조각[^.\n]*?없고\s*앱이[^.\n]*?어리면[^.\n]*?판정하지\s*않는다\.\s*앱이\s*없을\s*때와\s*$/.test(contextBefore);
}

const NODE_TEST_COUNTER_PATTERN = /(?<![A-Za-z0-9_-])node[ \t]+--test\b[^\r\n:]*:[ \t]*전체[ \t]+\d[\d,]*개[ \t]+실행[ \t]*,[ \t]*통과[ \t]+\d[\d,]*(?:개)?[ \t]*,[ \t]*실패[ \t]+\d[\d,]*(?:개)?[ \t]*,[ \t]*skip[ \t]+\d[\d,]*[ \t]*,[ \t]*cancelled[ \t]+\d[\d,]*[ \t]*,[ \t]*(todo)[ \t]+\d[\d,]*(?=[ \t]*(?:[.;!?]|$))/gi;

function nodeTestTodoCounterSpans(source) {
  const spans = [];
  for (const match of String(source).matchAll(NODE_TEST_COUNTER_PATTERN)) {
    const relativeStart = match[0].toLowerCase().lastIndexOf(match[1].toLowerCase());
    const start = match.index + relativeStart;
    spans.push({ start, end: start + match[1].length });
  }
  return spans;
}

function findOpenStatusOccurrences(text, { ignoreReportValidationDescriptions = true } = {}) {
  const source = String(text);
  const counterSpans = nodeTestTodoCounterSpans(source);
  return Array.from(source.matchAll(/미해결|미완료|미완|보류|TODO|FIXME/gi), match => {
    const start = match.index;
    return { term: match[0], start, end: start + match[0].length };
  }).filter(({ term, start, end }) => {
    if (/^TODO$/i.test(term) && counterSpans.some(span => span.start === start && span.end === end)) {
      return false;
    }
    const lineStart = source.lastIndexOf("\n", start) + 1;
    const nextLine = source.indexOf("\n", end);
    const lineEnd = nextLine === -1 ? source.length : nextLine;
    const contextBefore = source.slice(lineStart, start);
    return !isDescriptiveStatus(term, source.slice(lineStart, start), source.slice(end, lineEnd),
      contextBefore, ignoreReportValidationDescriptions);
  });
}

module.exports = { splitOpenStatusClauses, splitOpenStatusClauseSpans, findOpenStatusOccurrences };
