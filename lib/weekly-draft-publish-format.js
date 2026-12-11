function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const BLUE_HEADER = '#### <span style="color:blue">';
const REVIEW_MARKER = "**검토 필요(자동)**";
const PRESERVED_REVIEW_HEADING = "**이전 검토 항목**";

function prepareDraftFormat(header, draft, draftPath) {
  if (typeof header !== "string" || !header.trim()) {
    throw codedError("WEEKLY_DRAFT_HEADER", "게시할 머리줄을 확인할 수 없다. sectionHeader 설정을 확인한다.");
  }

  const canonicalHeader = header.trim();
  const kept = [];
  const lines = String(draft).split("\n");
  const hasOwnHeader = lines.some(line => line.trim() === canonicalHeader);
  for (const line of lines) {
    const trimmed = line.trim();
    if ((trimmed.includes(BLUE_HEADER) && trimmed !== canonicalHeader) || (!hasOwnHeader && /^####\s/.test(trimmed))) {
      throw codedError("WEEKLY_DRAFT_HEADER", `초안에 본문과 합쳐졌거나 다른 사람의 파란 머리줄이 있다: ${draftPath}`);
    }
    if (trimmed === canonicalHeader) continue;
    if (/^\*작성:.*\*$/.test(trimmed)) continue;
    if (trimmed === REVIEW_MARKER) {
      const indent = line.slice(0, line.length - line.trimStart().length);
      kept.push(`${indent}${PRESERVED_REVIEW_HEADING}`);
      continue;
    }
    kept.push(line);
  }

  while (kept.length && !kept[0].trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  while (kept.length && kept[kept.length - 1].trim() === "---") {
    kept.pop();
    while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  }

  return `${canonicalHeader}${kept.length ? `\n\n${kept.join("\n")}` : ""}\n`;
}

module.exports = { prepareDraftFormat };
