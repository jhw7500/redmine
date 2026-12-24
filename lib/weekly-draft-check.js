// 주간 초안 점검기 — 문제를 표시만 한다. 초안을 바꾸거나 막지 않는다.
const fs = require("node:fs");
const { bodyLines, numericTokens } = require("./weekly-draft-numbers");
const { FORBIDDEN } = require("./weekly-draft-score");
const { withoutLinks } = require("./weekly-draft-link-lines");
const store = require("./weekly-draft-store");
const { writeTextAtomic } = require("./report-artifact");

const MAX_LINE_CODEPOINTS = 100;
const MIN_FRAGMENT = 6;

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function splitCells(line) {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (/(?<!\\)\|$/.test(body)) body = body.slice(0, -1);
  return body.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

function parseEvidenceTables(markdown) {
  const lines = String(markdown).split("\n");
  const rows = [];
  let found = false;
  let unparsed = 0;
  let header = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim().startsWith("|")) { header = null; continue; }
    const cells = splitCells(line);
    if (!header) {
      const lineCol = cells.indexOf("초안 줄 번호");
      const typeCol = cells.indexOf("출처 종류");
      const quoteCol = cells.indexOf("원문 인용");
      if (lineCol >= 0 && typeCol >= 0 && quoteCol >= 0) {
        header = { size: cells.length, lineCol, typeCol, quoteCol, valueCol: cells.indexOf("값") };
        found = true;
      }
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (cells.length !== header.size) { unparsed += 1; continue; }
    rows.push({
      lines: (cells[header.lineCol].match(/\d+/g) || []).map(Number),
      value: header.valueCol >= 0 ? cells[header.valueCol] : "",
      sourceType: cells[header.typeCol],
      quote: cells[header.quoteCol],
      fileLine: i + 1,
    });
  }
  return { found, rows, unparsed };
}

function collectStrings(value, out) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectStrings(v, out));
}

function snapshotText(snapshot) {
  const out = [];
  collectStrings(snapshot, out);
  return out.join("\n");
}

const squash = (s) => String(s).replace(/\s+/g, " ").trim();

const quotePieces = (quote) => String(quote).split(/…|\.\.\./).map(squash).filter(Boolean);

function quoteFragments(quote) {
  return quotePieces(quote).filter((fragment) => [...fragment].length >= MIN_FRAGMENT);
}

function snapshotHaystack(snapshot) {
  return snapshot === null || snapshot === undefined ? null : squash(snapshotText(snapshot));
}

function snapshotQuoteStatus(row, snapshot, haystack = snapshotHaystack(snapshot)) {
  if (String(row.sourceType).toLowerCase() !== "snapshot") return { status: "outside_snapshot", fragments: [], missingFragments: [] };
  if (haystack === null) return { status: "unavailable", fragments: [], missingFragments: [] };
  const fragments = quoteFragments(row.quote);
  if (!fragments.length) return { status: "weak", fragments, missingFragments: [] };
  const missingFragments = fragments.filter((fragment) => !haystack.includes(fragment));
  return { status: missingFragments.length ? "missing" : "verified", fragments, missingFragments };
}

function checkNumbers(lines, rows) {
  const byLine = new Map();
  for (const row of rows) {
    const tokens = numericTokens(row.value);
    for (const n of row.lines) {
      if (!byLine.has(n)) byLine.set(n, new Set());
      tokens.forEach((t) => byLine.get(n).add(t));
    }
  }
  const anywhere = new Set();
  byLine.forEach((set) => set.forEach((t) => anywhere.add(t)));
  const numbers = [];
  for (const { lineNumber, text } of lines) {
    for (const token of numericTokens(text)) {
      if (byLine.get(lineNumber)?.has(token)) continue;
      numbers.push({ lineNumber, text, token, status: anywhere.has(token) ? "other_line" : "missing" });
    }
  }
  return numbers;
}

function checkQuotes(rows, snapshot) {
  const snapshotAvailable = snapshot !== null && snapshot !== undefined;
  const quotes = { snapshotAvailable, checked: 0, notChecked: 0, missing: [] };
  const weak = [];
  const compared = new Map();
  const haystack = snapshotHaystack(snapshot);
  for (const row of rows) {
    if (String(row.sourceType).toLowerCase() !== "snapshot" || !snapshotAvailable) {
      quotes.notChecked += 1;
      continue;
    }
    const { fragments, missingFragments } = snapshotQuoteStatus(row, snapshot, haystack);
    if (!fragments.length) {
      weak.push({ fileLine: row.fileLine, lines: row.lines, quote: squash(row.quote) });
      continue;
    }
    quotes.checked += 1;
    compared.set(row, fragments);
    for (const fragment of missingFragments) quotes.missing.push({ fileLine: row.fileLine, fragment });
  }
  return { quotes, weak, compared };
}

function checkValuesInQuotes(rows, compared) {
  const found = [];
  for (const row of rows) {
    if (!String(row.value).trim()) continue;
    const fragments = compared.get(row);
    const inQuote = new Set(fragments ? fragments.flatMap((f) => numericTokens(f)) : numericTokens(row.quote));
    for (const token of numericTokens(row.value)) {
      if (!inQuote.has(token)) found.push({ fileLine: row.fileLine, lines: row.lines, token, quote: squash(row.quote) });
    }
  }
  return found;
}

function checkGuide(lines) {
  const findings = [];
  for (const { lineNumber, text } of lines) {
    const trimmed = text.trim();
    for (const { name, pattern } of FORBIDDEN) {
      if (pattern.test(text)) findings.push({ lineNumber, text, rule: name });
    }
    if ([...trimmed].length > MAX_LINE_CODEPOINTS) findings.push({ lineNumber, text, rule: "100자 초과" });
    const ending = trimmed.replace(/<\/u>$/, "").replace(/\s*\([^()]*\)$/, "");
    if (/(\.|다)$/.test(ending)) findings.push({ lineNumber, text, rule: "어미" });
  }
  return findings;
}

function checkDraft({ draft, evidence, snapshot, previousFinal }) {
  const lines = bodyLines(withoutLinks(draft));
  const table = parseEvidenceTables(evidence);
  const previousFinalAvailable = typeof previousFinal === "string";
  const previous = previousFinalAvailable ? new Set(bodyLines(previousFinal).map((l) => l.text.trim())) : new Set();
  const sameAsLastWeek = lines
    .filter(({ text }) => /^\s/.test(text) && previous.has(text.trim()))
    .map(({ lineNumber, text }) => ({ lineNumber, text }));
  const { quotes, weak, compared } = checkQuotes(table.rows, snapshot);
  return {
    numbers: checkNumbers(lines, table.rows),
    quotes,
    weakQuotes: weak,
    valuesNotInQuote: checkValuesInQuotes(table.rows, compared),
    guide: checkGuide(lines),
    sameAsLastWeek,
    previousFinalAvailable,
    evidence: { found: table.found, rows: table.rows.length, unparsed: table.unparsed },
  };
}

function summarizeCheck(result) {
  return {
    numbersWithoutEvidence: result.numbers.filter((n) => n.status === "missing").length,
    numbersOnOtherLine: result.numbers.filter((n) => n.status === "other_line").length,
    snapshotQuotesMissing: result.quotes.missing.length,
    snapshotQuotesChecked: result.quotes.checked,
    snapshotQuotesWeak: result.weakQuotes.length,
    valuesNotInQuote: result.valuesNotInQuote.length,
    quotesNotChecked: result.quotes.notChecked,
    guideViolations: result.guide.length,
    sameAsLastWeek: result.sameAsLastWeek.length,
    evidenceRowsUnparsed: result.evidence.unparsed,
  };
}

function renderCheck(result, meetingDate) {
  const missing = result.numbers.filter((n) => n.status === "missing");
  const other = result.numbers.filter((n) => n.status === "other_line");
  const numberLine = (n) => `- L${n.lineNumber} \`${n.token}\` — ${n.text.trim()}`;
  const out = [`# 점검 결과 (${meetingDate})`, "표시만 한다. 초안은 바꾸지 않는다.", ""];
  const section = (title, items, note) => {
    out.push(title);
    if (note) out.push(note);
    else if (!items.length) out.push("- 없음");
    out.push(...items, "");
  };
  section(`## 근거표에 없는 수치: ${missing.length}`, missing.map(numberLine));
  section(`## 다른 줄에만 근거가 있는 수치: ${other.length}`, other.map(numberLine));
  const q = result.quotes;
  const quoteTitle = `## 스냅샷 인용: 대조 ${q.checked}행, 불일치 ${q.missing.length}`;
  if (q.snapshotAvailable) {
    const items = q.missing.map((m) => `- 근거표 ${m.fileLine}행: ${m.fragment}`);
    if (q.notChecked) items.push(`- 대조하지 않은 행: ${q.notChecked} (notion·git 등 스냅샷 밖 출처)`);
    section(quoteTitle, items);
  } else {
    section(quoteTitle, [], `- 스냅샷이 없어 대조하지 않았다 (행 ${q.notChecked})`);
  }
  const where = (r) => `근거표 L${r.fileLine} 초안 ${r.lines.length ? r.lines.map((n) => `L${n}`).join(",") : "-"}`;
  const quoteText = (r) => r.quote || "(빈 인용)";
  section(`## 인용이 없거나 짧은 스냅샷 행: ${result.weakQuotes.length}`, result.weakQuotes.map((r) => `- ${where(r)} — ${quoteText(r)}`));
  section(`## 값이 인용에 없는 근거 행: ${result.valuesNotInQuote.length}`, result.valuesNotInQuote.map((r) => `- ${where(r)} \`${r.token}\` — ${quoteText(r)}`));
  section(`## 작성 기준 위반: ${result.guide.length}`, result.guide.map((g) => `- L${g.lineNumber} [${g.rule}] ${g.text.trim()}`));
  const same = result.sameAsLastWeek.map((s) => `- L${s.lineNumber} ${s.text.trim()}`);
  section(`## 지난주 최종본과 같은 줄: ${same.length}`, same, result.previousFinalAvailable ? null : "- 이전 최종본이 없어 비교하지 않았다");
  const ev = result.evidence;
  section(`## 근거표: 행 ${ev.rows}, 읽지 못한 행 ${ev.unparsed}`, [], ev.found ? "- 근거표 표를 읽었다" : "- 근거표를 찾지 못했다");
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function runCheck(outputDir, meetingDate, options = {}) {
  const now = options.now || (() => new Date());
  store.assertMeetingDate(meetingDate);
  const draftPath = store.weekFile(outputDir, meetingDate, "draft");
  const draft = readIfExists(draftPath);
  if (draft === null) throw codedError("WEEKLY_DRAFT_MISSING", `${meetingDate}의 draft.md가 없다: ${draftPath}`);
  const evidence = readIfExists(store.weekFile(outputDir, meetingDate, "evidence")) || "";
  let snapshot = null;
  const snapshotRaw = readIfExists(store.weekFile(outputDir, meetingDate, "snapshot"));
  if (snapshotRaw !== null) {
    const snapshotPath = store.weekFile(outputDir, meetingDate, "snapshot");
    try {
      snapshot = JSON.parse(snapshotRaw);
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new Error("not an object");
    } catch (cause) {
      const error = codedError("WEEKLY_SNAPSHOT_INVALID", `snapshot.json을 읽을 수 없다: ${snapshotPath}`);
      error.cause = cause;
      throw error;
    }
  }
  // 건너뛴 회의의 최종본은 이번에 함께 싣는 글이므로 그보다 앞선, 이미 발표한 최종본과 견준다.
  const first = store.firstMeeting(outputDir, meetingDate);
  const prev = store.previousFinals(outputDir, first, 1)[0];
  const previousFinal = prev ? readIfExists(prev.path) : null;
  const result = checkDraft({ draft, evidence, snapshot, previousFinal });
  const checkPath = store.weekFile(outputDir, meetingDate, "check");
  writeTextAtomic(checkPath, renderCheck(result, meetingDate));
  store.updateRecord(outputDir, meetingDate, { checkedAt: now().toISOString(), check: summarizeCheck(result) }, { now });
  store.writeIndex(outputDir);
  return { result, checkPath };
}

module.exports = { parseEvidenceTables, quotePieces, snapshotText, snapshotHaystack, snapshotQuoteStatus, checkDraft, summarizeCheck, renderCheck, runCheck };
