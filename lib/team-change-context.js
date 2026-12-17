const { translateLine, stripTypePrefix } = require("./collector");

function reviewLabel(record) {
  if (!record.mergedAt) return record.commit ? "〔검토용 개별 커밋〕" : "";
  const time = Date.parse(record.mergedAt);
  if (!Number.isFinite(time)) return "";
  const notes = ["병합 시각 " + new Date(time).toISOString()];
  if (record.usedEvidence?.includes("linked_issue")) notes.push("이슈 목표 제외, 병합 제목과 변경란만 사용");
  const fields = record.pullRequest?.contract?.fields;
  if (fields && record.usedEvidence?.includes("pull_request")) {
    // Validation is clipped for display. Only fixed labels may cross from the full evidence.
    if (/(?:보드|실기|장비|실물|하드웨어)[ \t]*(?:시험|검증|테스트|확인)(?:은|을|는|를)?[ \t]*(?:미실시|미수행|생략|하지 않|안 했|수행하지 않|진행하지 않)/.test(fields.Validation)) {
      notes.push("실기 미검증 항목 있음");
    }
    if (/실패|미복구|미완료/.test(fields["Impact and risks"])) notes.push("실패·제약 관련 기록 있음");
  }
  return "〔검토용 " + notes.join(" / ") + "〕";
}

// A rewritten Git history can leave a PR review as a separate commit. Never
// infer its order from the array position or from a PR number alone.
function earlierReview(record, records) {
  if (!record.commit || !record.owner || !record.repository) return false;
  const review = record.renderedItem.match(/\n  ↳ 목적: PR #(\d+) 리뷰/);
  const scope = record.renderedItem.match(/^\w+\(([^)]+)\)!?:/)?.[1];
  if (!review || !scope) return false;
  const merges = records.filter(other => other.owner === record.owner
    && other.repository === record.repository && other.category === record.category
    && other.mergedAt && other.renderedItem?.match(/^\w+\(([^)]+)\)!?:/)?.[1] === scope);
  const original = merges.find(other => other.number === Number(review[1]));
  return original && merges.some(other => Date.parse(other.mergedAt) > Date.parse(original.mergedAt));
}

// Match the whole rendered entry before fact substitution. Never add metadata to the
// snapshot or validation source, and never guess between identical entries.
function annotateTeamChanges(annotated, snapshot, config) {
  const records = snapshot.sources?.git?.changeEvidence?.records;
  if (!Array.isArray(records) || !records.length) return annotated;
  const lines = snapshot.rawContent.split("\n");
  const output = annotated.split("\n");
  if (lines.length !== output.length) return annotated;
  const entries = new Map();
  const translation = { translationRules: config.translationRules || [] };
  for (const record of records) {
    const root = config.categories?.[record.category]?.parent;
    if (!root || !record.renderedItem) continue;
    const item = translateLine(stripTypePrefix(record.renderedItem.trim()), translation);
    const key = root + "\n" + item;
    entries.set(key, entries.has(key) ? null : record);
  }
  let root;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("- ")) root = lines[i].slice(2).trim();
    const bullet = lines[i].match(/^\s+- (.+)$/);
    if (!root || !bullet) continue;
    let item = bullet[1];
    let end = i + 1;
    while (/^\s+↳/.test(lines[end])) item += "\n" + lines[end++];
    const record = entries.get(root + "\n" + item);
    if (!record) continue;
    if (earlierReview(record, records)) {
      output.fill("", i, end);
      continue;
    }
    // An issue describes intended scope, not necessarily the merged behavior.
    if (record.usedEvidence?.includes("linked_issue") && /^  ↳ 목적:/.test(lines[i + 1])) {
      output[i + 1] = "";
    }
    const label = reviewLabel(record);
    if (label) output[i] += " " + label;
  }
  return output.join("\n");
}

module.exports = { annotateTeamChanges };
