const NON_BLOCKING_SOURCE_ITEM_WARNINGS = new Set([
  "missing_source_id",
  "duplicate_source_id",
]);

function isNonBlockingSourceItemWarning(issue) {
  if (issue.code === "source_selection_git_detail_thin") {
    return /^R\d{4}$/.test(issue.id || "");
  }
  return /^N\d{4}$/.test(issue.id || "")
    && NON_BLOCKING_SOURCE_ITEM_WARNINGS.has(issue.code);
}

function blockingWarnings(validation) {
  return (validation.issues || []).filter(
    (issue) => issue.severity === "warning" && !isNonBlockingSourceItemWarning(issue)
  );
}

function isPublishable(validation) {
  if (validation.status === "PASS") return true;
  if (validation.status !== "WARNING") return false;
  return blockingWarnings(validation).length === 0;
}

// 로그 한 줄에 쓸 경고 코드. 같은 코드는 한 번만 쓰고 개수를 붙인다.
function warningCodes(issues) {
  const counts = new Map();
  for (const { severity, code } of issues || []) {
    if (severity === "warning") counts.set(code, (counts.get(code) || 0) + 1);
  }
  return [...counts].map(([code, count]) => (count > 1 ? `${code}×${count}` : code)).join(", ");
}

module.exports = {
  blockingWarnings,
  isPublishable,
  warningCodes,
};
