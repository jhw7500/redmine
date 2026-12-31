const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");

// source-coverage keeps the parser it finds when it is loaded, so count from before that.
const draft = require("../annotated-draft");
const parse = draft.parseAnnotatedDraft;
let parsedLines = 0;
draft.parseAnnotatedDraft = (text) => {
  if (!String(text).includes("\n")) parsedLines += 1;
  return parse(text);
};
const { buildFactCatalog } = require("../fact-catalog");
const { sourceSectionPathAt } = require("../source-coverage");

const knownPaths = [["가상 제품", "앱"], ["가상 제품", "드라이버"], ["가상 도구"]];

test("finding the section of every fact parses each source line once, not once per fact", () => {
  const items = (name) => Array.from({ length: 40 }, (_, index) => `    - ${name} 가상 항목 ${index}번 3회 재시도`);
  const source = ["- 가상 제품", "  - 앱", ...items("앱"), "  - 드라이버", ...items("드라이버"), "- 가상 도구", ...items("도구")].join("\n");
  const lines = source.split("\n");
  parsedLines = 0;
  const { facts } = buildFactCatalog(source, [], { knownPaths });
  assert.ok(facts.length >= 240, `facts: ${facts.length}`);
  const sectionOf = (line) => (line <= 42 ? knownPaths[0] : line <= 83 ? knownPaths[1] : knownPaths[2]);
  for (const fact of facts) assert.deepEqual(fact.sourceSectionPath, sectionOf(fact.sourceLocation.line), `line ${fact.sourceLocation.line}`);
  assert.ok(parsedLines <= lines.length, `${parsedLines} line parses for ${lines.length} lines and ${facts.length} facts`);
});

test("the section follows the text at hand, not what stood on the same line before", () => {
  const item = "    - 가상 항목 3회";
  const at = (text) => sourceSectionPathAt(text, text.indexOf("3회"), knownPaths);
  assert.deepEqual(at(`- 가상 제품\n  - 앱\n${item}`), knownPaths[0]);
  assert.deepEqual(at(`- 가상 제품\n  - 드라이버\n${item}`), knownPaths[1]);
  assert.deepEqual(at(`- 가상 도구\n  - 드라이버\n${item}`), knownPaths[2]);
  assert.equal(at(`- 다른 제품\n  - 앱\n${item}`), null);
});
