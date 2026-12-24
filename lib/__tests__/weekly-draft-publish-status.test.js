const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { prepareDraftStatus } = require("../weekly-draft-publish-status");
const { validateNonFactRules } = require("../fact-validator");

function validateWith(issues) {
  return () => ({ issues });
}

test("prepareDraftStatus leaves a clean draft byte-for-byte unchanged", () => {
  const draft = "#### 제목\n\n- 완료 항목\n";
  assert.deepEqual(prepareDraftStatus(draft, validateWith([])), { draftContent: draft, reviewLines: [] });
});

test("prepareDraftStatus consumes the production validator issue shape", () => {
  const header = "#### 제목";
  const validate = (draft) => validateNonFactRules(draft, { sectionHeader: header });
  const result = prepareDraftStatus(`${header}\n\n- 샘플 설정 TODO\n`, validate);
  assert.equal(validate(result.draftContent).issues.length, 0);
  assert.deepEqual(result.reviewLines, ["작성 초안 표현 «샘플 설정 TODO» — 현재 상태 확인 필요"]);
});

test("prepareDraftStatus moves an unverified open status out of the main body", () => {
  const draft = "#### 제목\n\n- PIM\n  - 샘플 도구 고정 버그 미해결\n  - 완료 항목\n";
  const result = prepareDraftStatus(draft, validateWith([{
    severity: "error", code: "open_status_without_as_of", line: "- 샘플 도구 고정 버그 미해결",
  }]));
  assert.equal(result.draftContent.includes("미해결"), false);
  assert.match(result.draftContent, /완료 항목/);
  assert.deepEqual(result.reviewLines, ["작성 초안 표현 «샘플 도구 고정 버그 미해결» — 현재 상태 확인 필요"]);
});

test("prepareDraftStatus moves a possibly resolved assertion without claiming its outcome", () => {
  const draft = "#### 제목\n\n- 샘플 설정 (2026-12-09 기준 미해결)\n";
  const result = prepareDraftStatus(draft, validateWith([{
    severity: "warning", code: "open_status_resolution_evidence",
    line: "  - 샘플 설정 (2026-12-09 기준 미해결)", evidence: ["abc123 fix"],
  }]));
  assert.equal(result.draftContent.includes("미해결"), false);
  assert.deepEqual(result.reviewLines, ["작성 초안 표현 «샘플 설정 (2026-12-09 기준 미해결)» — 현재 상태 확인 필요"]);
});

test("prepareDraftStatus preserves unrelated text beside the questionable clause", () => {
  const draft = "#### 제목\n\n- 완료한 정리, 샘플 설정 TODO\n";
  const result = prepareDraftStatus(draft, validateWith([{
    severity: "error", code: "open_status_without_as_of", line: "샘플 설정 TODO",
  }]));
  assert.match(result.draftContent, /완료한 정리/);
  assert.equal(result.draftContent.includes("TODO"), false);
  assert.deepEqual(result.reviewLines, ["작성 초안 표현 «샘플 설정 TODO» — 현재 상태 확인 필요"]);
});

test("prepareDraftStatus reports one neutral line for overlapping verifier issues", () => {
  const header = "#### 제목";
  const draft = `${header}\n\n- 완료 항목; <img src=x> \`TODO.md\` 설정 (2026-12-01 기준 미해결)\n`;
  const validate = (content) => validateNonFactRules(content, {
    sectionHeader: header,
    repos: {},
    openIssueVerifierOptions: {
      unavailableRepos: { sample: { path: "/missing", reason: "fixture unavailable" } },
    },
  });
  const initialCodes = validate(draft).issues.map((issue) => issue.code);
  assert.ok(initialCodes.includes("open_status_repo_unavailable"));
  const result = prepareDraftStatus(draft, validate);
  assert.match(result.draftContent, /완료 항목/);
  assert.doesNotMatch(result.draftContent, /TODO\.md|img|미해결/);
  assert.deepEqual(result.reviewLines, [
    "작성 초안 표현 «TODO.md 설정 (2026-12-01 기준 미해결)» — 현재 상태 확인 필요",
  ]);
  assert.equal(validate(result.draftContent).issues.length, 0);
});

test("prepareDraftStatus removes duplicate questionable lines without echoing their markup", () => {
  const draft = "#### 제목\n\n- <b>샘플</b> TODO\n- <b>샘플</b> TODO\n";
  const issue = { severity: "error", code: "open_status_without_as_of", line: "- <b>샘플</b> TODO" };
  const result = prepareDraftStatus(draft, validateWith([issue, issue]));
  assert.doesNotMatch(result.draftContent, /<b>|TODO/);
  assert.deepEqual(result.reviewLines, ["작성 초안 표현 «샘플 TODO» — 현재 상태 확인 필요"]);
});

test("prepareDraftStatus bounds and neutralizes the attributed excerpt", () => {
  const expression = `<script>alert(1)</script> [문서](https://example.invalid/x) ${"긴표현".repeat(40)} TODO`;
  const draft = `#### 제목\n\n- ${expression}\n`;
  const result = prepareDraftStatus(draft, validateWith([{
    severity: "error", code: "open_status_without_as_of", line: `- ${expression}`,
  }]));
  assert.equal(result.reviewLines.length, 1);
  assert.doesNotMatch(result.reviewLines[0], /<|>|https?:|script/);
  assert.match(result.reviewLines[0], /문서.*…» — 현재 상태 확인 필요$/);
  const excerpt = result.reviewLines[0].match(/«(.*)»/)[1];
  assert.ok([...excerpt].length <= 80);
});

test("prepareDraftStatus removes unbalanced underline tags outside literal code", () => {
  const draft = "#### 제목\n\n- <u>완료 항목\n- `<u>` 예시\n";
  const result = prepareDraftStatus(draft, validateWith([{
    severity: "error", code: "underline_unbalanced",
  }]));
  assert.equal(result.draftContent, "#### 제목\n\n- 완료 항목\n- `<u>` 예시\n");
  assert.deepEqual(result.reviewLines, ["밑줄 표기를 자동 정리함 — 게시 내용 확인 필요"]);
});
