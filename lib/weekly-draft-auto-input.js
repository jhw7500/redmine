// 자동 초안의 입력 — 스냅샷과 Notion 본문을 Claude가 읽을 파일로 내보내고, 쓴 인용을 그 원문과 대조한다.
// 원문은 고치지 않는다. 근거표의 인용을 스냅샷과 글자 그대로 견주기 때문이다.
const { formatDateInTimeZone } = require("./collect-notion-api");
const { assertSafeCommitEvidence } = require("./collector");
const { CARRIED_MARK, EXISTING_MARK } = require("./notion-page-changes");
const { parseEvidenceTables, quotePieces, snapshotHaystack, snapshotQuoteStatus, snapshotText } = require("./weekly-draft-check");
const { bodyLines } = require("./weekly-draft-numbers");

// 기존 페이지의 본문 파일을 나누는 제목. 지시문도 이 이름으로 부른다.
const ADDED_PART = "[이번 구간에 추가되거나 고친 내용]";
const EARLIER_PART = "[구간 전에 쓴 내용]";

const fileStem = (value) => String(value || "etc").replace(/[^A-Za-z0-9_-]+/g, "-");
const pageFile = (pageId) => `notion-${fileStem(pageId)}.md`;
const block = (location, text) => `### 위치: ${location}\n${text || "(본문 없음)"}\n`;
// visibleBody는 계약 형식과 달라 검증한 근거로 쓰지 않은 본문이다. 초안은 사람이 확인하므로 자료로 넘긴다.
const bodyBlock = (location, item, title = "") =>
  block(`${location}.${item.visibleBody ? "visibleBody" : "rawBody"}${title}`, item.visibleBody || item.rawBody);

function recordText(record, location) {
  const parts = [];
  const pull = record.pullRequest;
  if (pull) {
    parts.push(`## ${record.repository}#${record.number} ${pull.title}`, `병합: ${record.mergedAt || "-"} (위치: ${location}.mergedAt) · ${pull.url || "-"}`, "");
    parts.push(bodyBlock(`${location}.pullRequest`, pull));
  }
  if (record.commit) {
    const { subject, hash, contract, visibleBody } = record.commit;
    parts.push(`## ${record.repository} 커밋 ${subject}`, `해시: ${hash || "-"}`, "");
    parts.push(visibleBody ? bodyBlock(`${location}.commit`, record.commit)
      : block(`${location}.commit.contract.fields`, Object.values(contract?.fields || {}).join("\n")));
  }
  (record.issues || []).forEach((issue, i) => parts.push(bodyBlock(`${location}.issues[${i}]`, issue, ` — #${issue.number} ${issue.title}`)));
  (record.coveredCommits || []).forEach((commit, i) => parts.push(bodyBlock(`${location}.coveredCommits[${i}]`, commit, ` — ${commit.subject}`)));
  return parts.join("\n");
}

// 새 페이지의 본문은 글자열이고, 기존 페이지는 이번 글과 옛 글이 나뉜 객체다.
function pageText(pageId, body) {
  if (typeof body === "string") return `# Notion 페이지 ${pageId}\n\n${body}\n`;
  return [
    `# Notion 페이지 ${pageId} (기존 페이지, ${formatDateInTimeZone(body.createdAt)} 생성)`,
    `# ${ADDED_PART}`, body.changedText,
    `# ${EARLIER_PART} 이것만으로는 쓰지 않는다. 이번 내용의 버전, 장비, 조건을 밝힐 때만 함께 인용한다`,
    body.earlierText === null ? "(읽지 못했다)" : body.earlierText || "(없음)",
  ].join("\n\n") + "\n";
}

function sourceFiles(snapshot, pages) {
  const sources = snapshot.sources || {};
  const files = [{ name: "summary.md", text: `# 수집 요약 (위치: rawContent)\n\n${snapshot.rawContent || ""}\n` }];

  const repos = new Map();
  (sources.git?.changeEvidence?.records || []).forEach((record, i) => {
    const name = `${fileStem(record.repository)}.md`;
    if (!repos.has(name)) repos.set(name, []);
    repos.get(name).push(recordText(record, `sources.git.changeEvidence.records[${i}]`));
  });
  repos.forEach((texts, name) => files.push({ name, text: texts.join("\n") }));

  const notes = sources.notion?.data || [];
  if (notes.length) {
    files.push({ name: "notion.md", text: notes.map((note, i) => [
      `## 위치: sources.notion.data[${i}] — ${note.title}`,
      `날짜: ${note.date || "-"} (위치: sources.notion.data[${i}].date) · 태그: ${(note.tags || []).join(", ") || "-"} · 페이지: ${note.pageId || "-"}`,
      pages.has(note.pageId) ? `본문 파일: ${pageFile(note.pageId)}` : "본문을 읽지 못했다.",
      note.summary || "",
    ].join("\n")).join("\n\n") });
  }
  pages.forEach((body, pageId) => files.push({ name: pageFile(pageId), text: pageText(pageId, body) }));

  const sessions = sources.session?.data || [];
  if (sessions.length) {
    files.push({ name: "session.md", text: sessions.map((s, i) => [
      `## 위치: sources.session.data[${i}] — ${s.title} (${s.date || "-"})`, s.summary || "", ...(s.items || []).map((item) => `- ${item}`),
    ].join("\n")).join("\n\n") });
  }
  return files;
}

// 읽지 못한 페이지와 비밀값이 의심되는 페이지는 뺀다. 오류 본문에는 비공개 내용이 있을 수 있어 코드만 남긴다.
// 기존 페이지의 이번 글은 스냅샷에 있으므로 옛 글만 읽는다. 옛 글을 읽지 못해도 이번 글은 넘긴다.
async function readPages(snapshot, { fetchPage, fetchEarlier, assertSafe = assertSafeCommitEvidence }) {
  const pages = new Map();
  const notes = new Map((snapshot.sources?.notion?.data || []).filter((note) => note.pageId).map((note) => [note.pageId, note]));
  for (const [pageId, { existingPage }] of notes) {
    if (existingPage) pages.set(pageId, { ...existingPage, earlierText: null });
    try {
      const text = await (existingPage ? fetchEarlier : fetchPage)(pageId);
      assertSafe(text);
      pages.set(pageId, existingPage ? { ...existingPage, earlierText: text } : text);
    } catch (error) {
      console.warn(`[auto] Notion 본문 제외: ${pageId} (${error.code || error.status || "오류"})`);
    }
  }
  return pages;
}

// 원문에 있는 글자라도 숫자나 영문 낱말의 중간을 자르면 다른 값이 된다(199 ms의 99 ms, 1.0.0.15의 1.0.0.1).
const CUT = /\p{Nd}[.,:/．，：／－-]?\n\p{Nd}|\p{Nd}\n[.,:/．，：／－-]\p{Nd}|[A-Za-z]\n[A-Za-z]/u;
const cutsAt = (text, at) => CUT.test(`${text.slice(Math.max(0, at - 2), at)}\n${text.slice(at, at + 2)}`);

function hasWhole(haystack, piece) {
  for (let at = haystack.indexOf(piece); at >= 0; at = haystack.indexOf(piece, at + 1)) {
    if (!cutsAt(haystack, at) && !cutsAt(haystack, at + piece.length)) return true;
  }
  return false;
}

// 이번 주에 쓴 글만 남긴 원문. 기존 페이지의 제목과 옛 글은 이번 주에 한 일의 근거가 되지 못한다.
function thisWeekHaystacks(snapshot, pages) {
  const without = (marks, text) => text.split("\n").filter((line) => !marks.some((mark) => line.includes(mark))).join("\n");
  return {
    snapshot: snapshotHaystack(without([EXISTING_MARK, CARRIED_MARK], snapshotText({ ...snapshot, skippedPageUpdates: [] }))),
    notion: snapshotHaystack([...pages.values()].map((body) => (typeof body === "string" ? body : without([CARRIED_MARK], body.changedText)))),
  };
}

const DAY = /\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?/g;

// 게시 점검은 Notion 인용과 여섯 글자보다 짧은 조각을 원문과 견주지 않는다. 사람이 확인하지 않는 자동 게시에서는 여기서 모두 견준다.
function unverifiedQuotes(evidence, snapshot, pages) {
  const haystacks = { snapshot: snapshotHaystack(snapshot), notion: snapshotHaystack([...pages.values()]) };
  const thisWeek = thisWeekHaystacks(snapshot, pages);
  // 날짜만 옮긴 인용은 이번 주 근거로 치지 않는다. 옛 글의 상태에 이번 날짜만 붙인 줄이 지나가지 않게 한다.
  const quotesThisWeek = (type, pieces) => pieces.some((piece) => hasWhole(thisWeek[type], piece)
    && snapshotQuoteStatus({ sourceType: "snapshot", quote: piece.replace(DAY, "") }, null, "").status !== "weak");

  const backed = new Set();
  const rows = parseEvidenceTables(evidence).rows.map((row) => {
    const type = String(row.sourceType).toLowerCase();
    const at = { fileLine: row.fileLine, lines: row.lines, quote: row.quote };
    if (!haystacks[type] && haystacks[type] !== "") return { at, reason: "출처 종류는 snapshot이나 notion이어야 한다" };
    const { status } = snapshotQuoteStatus({ ...row, sourceType: "snapshot" }, null, haystacks[type]);
    if (status === "weak") return { at, reason: "인용이 없거나 짧다" };
    const pieces = quotePieces(row.quote);
    const missing = pieces.filter((piece) => !hasWhole(haystacks[type], piece));
    if (missing.length) return { at, reason: `인용이 원문에 없다(없거나 숫자·낱말 중간에서 잘린 부분: ${missing.join(" / ")})` };
    if (quotesThisWeek(type, pieces)) row.lines.forEach((line) => backed.add(line));
    return { at, old: pieces.some((piece) => !hasWhole(thisWeek[type], piece)) };
  });
  return rows.flatMap(({ at, reason, old }) => {
    if (reason) return [{ ...at, reason }];
    const lines = old ? at.lines.filter((line) => !backed.has(line)) : [];
    return lines.length ? [{ ...at, lines, reason: "이번에 바뀐 내용의 근거가 없다(구간 전에 쓴 내용이나 기존 페이지의 제목뿐이다)" }] : [];
  });
}

// 표로 읽히지 않은 줄의 인용은 원문과 대조되지 않는다. 대조를 통과한 것으로 치지 않도록 따로 찾는다.
function unreadTableLines(evidence) {
  const read = new Set(parseEvidenceTables(evidence).rows.map((row) => row.fileLine));
  const isHeader = (text) => ["초안 줄 번호", "출처 종류", "원문 인용"].every((name) => text.includes(name));
  return String(evidence).split("\n").map((text, i) => ({ fileLine: i + 1, text: text.trim() }))
    .filter(({ fileLine, text }) => text.includes("|") && !read.has(fileLine) && !isHeader(text) && !/^[\s|:-]+$/.test(text));
}

// 첫 두 단계에서 하위 줄이 있는 줄은 프로젝트 이름과 묶음 제목이다. 나머지는 사실을 적은 줄이므로 근거 행이 있어야 한다.
function linesWithoutEvidence(draft, evidence) {
  const covered = new Set(parseEvidenceTables(evidence).rows.flatMap((row) => row.lines));
  const indent = (line) => line.text.match(/^\s*/)[0].length;
  const lines = bodyLines(draft);
  let above = [];
  return lines.filter((line, i) => {
    above = above.filter((n) => n < indent(line));
    const isTitle = above.length < 2 && lines[i + 1] && indent(lines[i + 1]) > indent(line);
    above.push(indent(line));
    return !covered.has(line.lineNumber) && !isTitle;
  });
}

// 수치와 근거 점검은 bodyLines가 돌려준 줄만 본다. 그 밖의 글은 점검 없이 위키로 나갈 수 있다.
function uncheckedDraftLines(draft, header) {
  const checked = new Set(bodyLines(draft).map((line) => line.lineNumber));
  return String(draft).split("\n").map((text, i) => ({ lineNumber: i + 1, text: text.trim() }))
    .filter(({ lineNumber, text }) => text && text !== "---" && text !== header.trim() && !checked.has(lineNumber));
}

module.exports = { ADDED_PART, EARLIER_PART, sourceFiles, readPages, unverifiedQuotes, unreadTableLines, linesWithoutEvidence, uncheckedDraftLines };
