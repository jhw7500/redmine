const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { splitLinks, joinLinks, withoutLinks, linkedDocuments, renderLink } = require("../weekly-draft-link-lines");

const LINK = "    - 자료: [설정 안내 1.0](https://claude.ai/artifact/AAAA1111BBBB)";
const SECOND = "    - 자료: [측정표.xlsx · 요청 시 공유](https://files.example.invalid/a/12)";
const DRAFT = `#### 제목\n\n- 장비 A\n  - 재시도 3회로 확대\n${LINK}\n${SECOND}\n  - 지연 20 ms\n`;

test("link lines are taken out and put back in the same place", () => {
  const { text, links } = splitLinks(DRAFT);
  assert.equal(text, "#### 제목\n\n- 장비 A\n  - 재시도 3회로 확대\n  - 지연 20 ms\n");
  assert.equal(joinLinks(text, links), DRAFT);
  assert.equal(joinLinks(text.replace("확대", "확대 (수치 확인 필요)"), links), DRAFT.replace("확대", "확대 (수치 확인 필요)"));
  assert.equal(withoutLinks(DRAFT), text);
});

test("only a line that is nothing but one document link counts as a link line", () => {
  for (const line of ["  - 자료: 3회 측정", `${LINK} 재시도 5회`, "  - 재시도 5회 - 자료: [가](https://a.example.invalid/1)", "  - 자료: [가](javascript:alert(1))", "자료: [가](https://a.example.invalid/1)"]) {
    assert.equal(withoutLinks(`- 장비\n${line}\n`), `- 장비\n${line}\n`, line);
  }
});

test("linked documents are read back with their title and sharing", () => {
  assert.deepEqual(linkedDocuments(DRAFT), [
    { title: "설정 안내 1.0", url: "https://claude.ai/artifact/AAAA1111BBBB", shared: true },
    { title: "측정표.xlsx", url: "https://files.example.invalid/a/12", shared: false },
  ]);
  assert.equal(renderLink("    ", linkedDocuments(DRAFT)[1]), SECOND);
});
