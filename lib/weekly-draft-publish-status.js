const { splitOpenStatusClauseSpans } = require("./open-status-clauses");
const { isLinkLine } = require("./weekly-draft-link-lines");

const isOpenStatusIssue = (issue) => String(issue.code || "").startsWith("open_status_");
const MAX_EXCERPT_CODEPOINTS = 80;
const UNDERLINE_NOTICE = "밑줄 표기를 자동 정리함 — 게시 내용 확인 필요";

function removeMarkupTags(text) {
  return String(text).split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, index) => index % 2 === 0 ? part.replace(/<\/?u>/gi, "") : part)
    .join("");
}

function safeExcerpt(text) {
  let plain = String(text)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "[링크]")
    .replace(/<[^>\n]*>/g, "")
    .replace(/[`*~]/g, "")
    .replace(/[{}\[\]<>]/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, "")
    .replace(/[«»]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const codepoints = [...plain];
  if (codepoints.length > MAX_EXCERPT_CODEPOINTS) plain = `${codepoints.slice(0, MAX_EXCERPT_CODEPOINTS - 1).join("")}…`;
  return plain || "내용을 표시할 수 없는 상태 주장";
}

function removeStatusClaims(draft, issueLines) {
  const reviewLines = [];
  const output = [];
  let parentRemoved = false;
  String(draft).split("\n").forEach((line) => {
    if (isLinkLine(line)) {
      // 붙어 있던 문장이 빠지면 링크도 뺀다. 남기면 위 항목의 자료로 읽힌다.
      if (parentRemoved) reviewLines.push(`작성 초안 표현 «${safeExcerpt(line)}» — 붙어 있던 문장과 함께 뺌`);
      else output.push(line);
      return;
    }
    if (line.trim()) parentRemoved = false;
    const clauses = splitOpenStatusClauseSpans(line)
      .filter(({ text }) => issueLines.has(text))
      .sort((left, right) => right.start - left.start);
    if (!clauses.length) {
      output.push(line);
      return;
    }
    let kept = line;
    for (const clause of clauses) kept = kept.slice(0, clause.start) + kept.slice(clause.end);
    kept = kept
      .replace(/^(\s*(?:[-*+]\s*)?)[,;|]\s*/, "$1")
      .replace(/\s*[,;|]\s*$/, "")
      .trimEnd();
    parentRemoved = /^\s*(?:[-*+]\s*)?$/.test(kept);
    if (!parentRemoved) output.push(kept);
    for (const clause of [...clauses].reverse()) {
      reviewLines.push(`작성 초안 표현 «${safeExcerpt(clause.text)}» — 현재 상태 확인 필요`);
    }
  });
  return { draftContent: output.join("\n"), reviewLines };
}

function prepareDraftStatus(draft, validate) {
  let draftContent = String(draft);
  const first = validate(draftContent);
  const issueLines = new Set((first.issues || [])
    .filter(isOpenStatusIssue)
    .map((issue) => String(issue.line || "").trim())
    .filter(Boolean));
  const status = removeStatusClaims(draftContent, issueLines);
  draftContent = status.draftContent;
  const reviewLines = status.reviewLines;
  const markupCheck = draftContent !== draft && /<\/?u>/.test(draftContent) ? validate(draftContent) : first;
  if (markupCheck.issues.some((issue) => issue.code === "underline_unbalanced")) {
    draftContent = removeMarkupTags(draftContent);
    reviewLines.push(UNDERLINE_NOTICE);
  }
  return { draftContent, reviewLines: [...new Set(reviewLines)] };
}

module.exports = { prepareDraftStatus, UNDERLINE_NOTICE };
