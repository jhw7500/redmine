const { checkDraft, parseEvidenceTables, snapshotHaystack, snapshotQuoteStatus } = require("./weekly-draft-check");
const { bodyLines, numericTokens } = require("./weekly-draft-numbers");

function draftForNumericReview(draft) {
  let reviewFooter = false;
  return String(draft).split("\n").map((line) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("**검토 필요(자동)**")) reviewFooter = true;
    if (reviewFooter || trimmed.startsWith("*작성:") || trimmed === "---") return "";
    return line;
  }).join("\n");
}

function numericReview(reviewDraft, rows, evidence, snapshot, haystack, repairs) {
  const result = checkDraft({ draft: reviewDraft, evidence, snapshot, previousFinal: null });
  const draftTokens = new Map(bodyLines(reviewDraft).map(({ lineNumber, text }) => [lineNumber, new Set(numericTokens(text))]));
  const repairedDraftTokens = new Set(repairs.map(({ lineNumber, oldToken }) => `${lineNumber}\0${oldToken}`));
  const repairedEvidenceTokens = new Set(repairs.map(({ fileLine, oldToken }) => `${fileLine}\0${oldToken}`));
  const affectedLines = new Set();
  const unresolvedNumbers = result.numbers
    .filter(({ lineNumber, token }) => !repairedDraftTokens.has(`${lineNumber}\0${token}`));
  unresolvedNumbers.forEach(({ lineNumber }) => affectedLines.add(lineNumber));
  const lines = unresolvedNumbers.map(({ lineNumber, token, status }) =>
    `초안 L${lineNumber} 수치 ${token}: ${status === "other_line" ? "근거표가 다른 초안 줄을 가리킴" : "근거표에서 확인되지 않음"}`);
  const unresolvedValues = result.valuesNotInQuote
    .filter(({ fileLine, token, lines }) => !repairedEvidenceTokens.has(`${fileLine}\0${token}`)
      && lines.some(n => draftTokens.get(n)?.has(token)));
  for (const finding of unresolvedValues) {
    for (const n of finding.lines) {
      if (draftTokens.get(n)?.has(finding.token)) affectedLines.add(n);
    }
  }
  lines.push(...unresolvedValues.map(({ fileLine, token }) =>
    `근거표 L${fileLine} 수치 ${token}: 원문 인용에서 확인되지 않음`));
  for (const row of rows) {
    const status = snapshotQuoteStatus(row, snapshot, haystack).status;
    if (!["weak", "missing", "unavailable"].includes(status)) continue;
    const relevant = numericTokens(row.value).filter((token) =>
      row.lines.some((lineNumber) => draftTokens.get(lineNumber)?.has(token)));
    const reason = status === "weak" ? "스냅샷 인용이 없거나 짧음"
      : status === "missing" ? "스냅샷 원문에서 인용을 확인하지 못함" : "스냅샷이 없어 인용을 확인하지 못함";
    for (const token of relevant) {
      lines.push(`근거표 L${row.fileLine} 수치 ${token}: ${reason}`);
      row.lines.filter((lineNumber) => draftTokens.get(lineNumber)?.has(token))
        .forEach((lineNumber) => affectedLines.add(lineNumber));
    }
  }
  return { lines: [...new Set(lines)], affectedLines };
}

function calendarDate(text) {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!matched) return false;
  const [year, month, day] = matched.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const compact = (text) => String(text).replace(/^\s*[-*+]\s+/, "").replace(/\s+/g, " ").trim();

function replaceOnce(text, token, replacement) {
  const index = text.indexOf(token);
  return index < 0 ? null : `${text.slice(0, index)}${replacement}${text.slice(index + token.length)}`;
}

const scalarNumber = /^\p{Decimal_Number}+(?:[.．]\p{Decimal_Number}+)?$/u;

function genericNumericRepair(line, lineNumber, linkedRows, snapshot, haystack) {
  if (linkedRows.length !== 1) return null;
  const draftTokens = numericTokens(line);
  if (draftTokens.length !== 1) return null;
  const [oldToken] = draftTokens;
  if (line.split(oldToken).length !== 2) return null;
  if (!scalarNumber.test(oldToken) || /[%％]|비율|백분율/.test(line)) return null;
  const tokenIndex = line.indexOf(oldToken);
  if (tokenIndex < 1 || !/\s/.test(line[tokenIndex - 1])) return null;
  const [row] = linkedRows;
  const sourceTokens = numericTokens(row.quote);
  const values = numericTokens(row.value);
  if (sourceTokens.length !== 1 || values.length !== 1 || values[0] !== oldToken) return null;
  const [newToken] = sourceTokens;
  if (newToken === oldToken || !scalarNumber.test(newToken) || /…|\.\.\./.test(row.quote)) return null;
  if (snapshotQuoteStatus(row, snapshot, haystack).status !== "verified") return null;
  const draftShape = compact(replaceOnce(line, oldToken, "#"));
  const quoteShape = compact(replaceOnce(row.quote, newToken, "#"));
  if (draftShape !== quoteShape) return null;
  return { lineNumber, fileLine: row.fileLine, oldToken, newToken };
}

function prepareNumericEvidence(draft, evidence, snapshot) {
  const rows = parseEvidenceTables(evidence).rows;
  const haystack = snapshotHaystack(snapshot);
  const byLine = new Map();
  for (const row of rows) {
    for (const lineNumber of row.lines) {
      if (!byLine.has(lineNumber)) byLine.set(lineNumber, []);
      byLine.get(lineNumber).push(row);
    }
  }
  const reviewDraft = draftForNumericReview(draft);
  const bodyNumbers = new Set(bodyLines(reviewDraft).map(({ lineNumber }) => lineNumber));
  const repairs = [];
  const repairedContent = String(draft).split("\n").map((line, index) => {
    const lineNumber = index + 1;
    if (!bodyNumbers.has(lineNumber)) return line;
    const linkedRows = byLine.get(lineNumber) || [];
    const matches = [...line.matchAll(/확인일\s+(\d{1,2})\/(\d{1,2})(?![\p{L}\p{N}_/.])/gu)];
    if (matches.length === 1) {
      const [abbreviated] = matches;
      const monthDay = `${abbreviated[1].padStart(2, "0")}-${abbreviated[2].padStart(2, "0")}`;
      const oldToken = `${abbreviated[1]}/${abbreviated[2]}`;
      const linkedDates = linkedRows.flatMap((row) => row.quote.match(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g) || []);
      const distinctDates = [...new Set(linkedDates)];
      const [fullDate] = distinctDates;
      if (numericTokens(line).includes(oldToken) && line.split(oldToken).length === 2 && distinctDates.length === 1 && fullDate.endsWith(monthDay) && calendarDate(fullDate)) {
        const corroboratingRows = linkedRows.filter((row) => {
          const rolePattern = new RegExp(`확인일(?:은|이|:)?\\s*${fullDate.replace(/-/g, "\\-")}`);
          const values = new Set(numericTokens(row.value));
          return rolePattern.test(row.quote) && (values.has(oldToken) || values.has(fullDate))
            && snapshotQuoteStatus(row, snapshot, haystack).status === "verified";
        });
        if (corroboratingRows.length === 1) {
          const [row] = corroboratingRows;
          repairs.push({ lineNumber, fileLine: row.fileLine, oldToken });
          return `${line.slice(0, abbreviated.index)}${abbreviated[0].replace(oldToken, fullDate)}${line.slice(abbreviated.index + abbreviated[0].length)}`;
        }
      }
    }
    const generic = genericNumericRepair(line, lineNumber, linkedRows, snapshot, haystack);
    if (generic) {
      repairs.push(generic);
      return replaceOnce(line, generic.oldToken, generic.newToken);
    }
    return line;
  }).join("\n");
  const review = numericReview(reviewDraft, rows, evidence, snapshot, haystack, repairs);
  const draftContent = repairedContent.split("\n").map((line, index) => {
    if (!review.affectedLines.has(index + 1) || line.endsWith(" (수치 확인 필요)")) return line;
    return `${line} (수치 확인 필요)`;
  }).join("\n");
  return { draftContent, reviewLines: review.lines };
}

module.exports = { prepareNumericEvidence };
