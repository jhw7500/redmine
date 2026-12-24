const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { buildFactCatalog } = require("../fact-catalog");
const { annotateFactReferences, expandFactReferences } = require("../fact-references");
const { validateAnnotatedReport } = require("../fact-validator");
const { hashObject } = require("../report-artifact");
const { createFactContextProjection } = require("../fact-context-projection");

const header = '#### <span style="color:blue">조현우</span>';
const options = { sectionHeader: header, reportDepth: 3 };
const report = (line) => `${header}\n- ${line}\n`;
const annotate = (raw, catalog) => expandFactReferences(annotateFactReferences(raw, catalog), catalog);
const validate = (raw, content, catalog, overrides = {}) =>
  validateAnnotatedReport(raw, content, catalog, { ...options, ...overrides }).validation;

test("unlabelled references bind their source clause while other prose can be rewritten", () => {
  const sourceLine = "[Notion] sd-mount 진단과 actions.log 유지, #140·#141 진단 범위";
  const raw = report(`${sourceLine}\n- 이전 문서 정리`);
  const catalog = buildFactCatalog(raw);
  assert.deepEqual(catalog.facts.map(({ raw: value, type, subject }) => [value, type, subject]), [
    ["140", "reference_number", "hash_reference"],
    ["141", "reference_number", "hash_reference"],
  ]);
  assert.deepEqual(catalog.facts[0].semantic.referenceContext, ["조현우", sourceLine]);
  const preserved = annotate(raw, catalog).replace("이전 문서 정리", "운영 문서의 설명을 보강");
  assert.equal(validate(raw, preserved, catalog).status, "PASS");
  const marked = report("actions.log 유지와 진단 범위 정리 (#[[fact:Q0001|140]]·#[[fact:Q0002|141]])");
  assert.equal(validate(raw, marked, catalog).status, "FAIL");
});

test("hash reference lists allow Korean particles and display-only underline markup", () => {
  for (const separator of ["·", ", ", " / "]) {
    const raw = report(`[Notion] 진단 범위: #140${separator}#141은 기록에 연결`);
    const catalog = buildFactCatalog(raw);
    const content = report(`<u>진단 범위: #[[fact:Q0001|140]]${separator}#[[fact:Q0002|141]]은 기록에 연결</u>`);
    assert.equal(validate(raw, content, catalog).status, "PASS", separator);
  }
});

test("hash references cannot change value, lose their hash, or acquire a quantity unit", () => {
  const raw = report("진단 범위 (#140)");
  const catalog = buildFactCatalog(raw);
  const fact = catalog.facts[0];
  for (const line of [
    `진단 범위 (#[[fact:${fact.id}|142]])`,
    `진단 범위 ([[fact:${fact.id}|140]])`,
    `진단 범위 (#[[fact:${fact.id}|140]]ms)`,
    `진단 범위 (#[[fact:${fact.id}|140]]채널)`,
    `진단 범위 (#[[fact:${fact.id}|140]] 개 센서)`,
    "진단 범위 (#140)",
  ]) {
    assert.equal(validate(raw, report(line), catalog).status, "FAIL", line);
  }
});

test("a hash reference does not infer PR or issue kind in either direction", () => {
  for (const [source, output] of [
    ["진단 범위 (#140)", "진단 범위 (PR #140)"],
    ["진단 범위 (#140)", "진단 범위 (이슈 #140)"],
    ["진단 범위 (PR #140)", "진단 범위 (#140)"],
    ["진단 범위 (이슈 #140)", "진단 범위 (#140)"],
  ]) {
    const raw = report(source);
    const catalog = buildFactCatalog(raw);
    const fact = catalog.facts[0];
    const marked = report(output).replace("140", `[[fact:${fact.id}|140]]`);
    const validation = validate(raw, marked, catalog);
    assert.equal(validation.status, "FAIL", `${source} -> ${output}`);
    assert.ok(validation.issues.some((issue) => issue.code === "fact_subject_mismatch"));
  }
});

test("labelled references reject markup, incomplete tokens, and inherited destinations", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = report(`${label} #140`);
    const catalog = buildFactCatalog(raw);
    const marked = `${label} #[[fact:Q0001|140]]`;
    for (const line of [
      `[${marked}](https://example.test/wrong)`, `![${marked}](https://example.test/wrong)`,
      `[기록](${marked})`, `[기록]: ${marked}`, `[기록]:\n- ${marked}`,
      `<a href="https://example.test/wrong">${marked}</a>`,
      `<a href="\n- ${marked}\n">기록</a>`, `\`${marked}\``,
      `\`\`\`text\n- ${marked}\n\`\`\``, `[기록](\n- ${marked}\n)`,
      `${marked}/../../wrong`, `${marked}.md`, `${marked}?view=diff`, `${marked}#section`,
      `${marked}\\path`, `${marked}abc`, `${marked}\u200d`,
      `\\${marked}`, `${label} \\#[[fact:Q0001|140]]`, `repo/${marked}`,
    ]) {
      const validation = validate(raw, report(line), catalog);
      assert.equal(validation.status, "FAIL", `${label}: ${line}`);
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"), line);
    }
    for (const content of [
      `${header}\n    ${marked}\n`, `${header}\n    - ${marked}\n`, report(`    ${marked}`),
    ]) {
      assert.equal(validate(raw, content, catalog).status, "FAIL", content);
    }
  }
});

test("plain labelled references preserve safe lists, canonical text, and sentence rewrites", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = report(`[Notion] 검증 (${label} #140·#141)`);
    const catalog = buildFactCatalog(raw);
    assert.ok(catalog.facts.every(fact => fact.type === "reference_number"));
    const content = report(`<u>후속 확인 (${label} #[[fact:Q0001|140]]·#[[fact:Q0002|141]])</u>`);
    assert.equal(validate(raw, content, catalog).status, "PASS", label);
    for (const text of [`${label} #140`, `${label}#140`]) {
      const plain = buildFactCatalog(text);
      assert.equal(plain.facts[0].type, "reference_number", text);
      assert.equal(validate(text, report(`${label} #[[fact:Q0001|140]] 확인`), plain).status, "PASS", text);
    }
  }
});

test("labelled references cannot become ATX headings inside list items", () => {
  const knownPaths = [["PIM"]];
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = `${header}\n- PIM\n  - ${label} #140\n`;
    const catalog = buildFactCatalog(raw, [], { knownPaths });
    const marked = annotate(raw, catalog);
    assert.equal(validate(raw, marked, catalog, { knownPaths }).status, "PASS");
    for (const opener of ["# ", "## ", "### ", "#### ", "##### ", "###### ", "#\t", "######\t"]) {
      for (const marker of ["- ", "+ ", "* ", "-    "]) {
        for (const containers of ["", "- ", "+ ", "* ", "1. ", "2) ", "- - ", "+ 3) "]) {
          const content = marked.replace(`  - ${label}`, `  ${marker}${containers}${opener}${label}`);
          const validation = validate(raw, content, catalog, { knownPaths });
          assert.equal(validation.status, "FAIL", content);
          assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
        }
      }
    }
  }
});

test("Notion prefix omission cannot turn a plain labelled reference into a heading", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    for (const opener of ["#", "######", "- #", "+ - ######"]) {
      const raw = report(`[Notion] ${opener} ${label} #140`);
      const catalog = buildFactCatalog(raw);
      assert.equal(catalog.facts[0].type, "reference_number");
      const marked = annotate(raw, catalog);
      assert.equal(validate(raw, marked, catalog).status, "PASS");
      assert.equal(validate(raw, marked.replace("[Notion] ", ""), catalog).status, "FAIL");
    }
  }
});

test("list-body headings cannot restore reference promotion in children or later sections", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = report(`${label} #140`);
    const catalog = buildFactCatalog(raw);
    const ref = `${label} #[[fact:Q0001|140]]`;
    for (const body of [
      `- #\n  - ${ref}`, `- ######\n- ${ref}`, `- ### Topic\n\n## Later\n- ${ref}`,
    ]) {
      const content = `${header}\n${body}\n`;
      const validation = validate(raw, content, catalog);
      assert.equal(validation.status, "FAIL", content);
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
    }
  }
});

test("source list-body headings retain quantity grammar and canonical round trips", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    for (const opener of ["###", "- #", "+ - ######", "1. ##", "2) + #"]) {
      const raw = report(`${opener} ${label} #140`);
      const catalog = buildFactCatalog(raw);
      assert.ok(catalog.facts.every(fact => fact.type !== "reference_number"), raw);
      assert.equal(validate(raw, annotate(raw, catalog), catalog).status, "PASS", raw);
    }
  }
});

test("labelled references cannot become setext headings inside list items", () => {
  const knownPaths = [["PIM"]];
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = `${header}\n- PIM\n  - ${label} #140\n`;
    const catalog = buildFactCatalog(raw, [], { knownPaths });
    const marked = annotate(raw, catalog);
    assert.equal(validate(raw, marked, catalog, { knownPaths }).status, "PASS");
    for (const underline of ["=", "===", "-", "---", "===   ", "---\t", "-  "]) {
      for (const indent of ["    ", "     ", "       ", "\t"]) {
        for (const between of ["", "    ↳ 변경: 설명\n", "        - foo\n", "        # foo\n"]) {
          const content = `${marked}${between}${indent}${underline}\n`;
          const validation = validate(raw, content, catalog, { knownPaths });
          assert.equal(validation.status, "FAIL", JSON.stringify(content));
          assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
        }
      }
    }
  }
});

test("setext headings cannot restore reference promotion in later list items", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = report(`${label} #140`);
    const catalog = buildFactCatalog(raw);
    const ref = `${label} #[[fact:Q0001|140]]`;
    for (const body of [`- Topic\n  ---\n- ${ref}`, `- Topic\n  ===\n\n## Later\n- ${ref}`]) {
      const content = `${header}\n${body}\n`;
      const validation = validate(raw, content, catalog);
      assert.equal(validation.status, "FAIL", content);
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
    }
  }
});

test("source setext list headings retain quantity grammar and canonical round trips", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    for (const underline of ["  ---", "  ===", "  ↳ 설명\n  -", "\t="]) {
      const raw = `${header}\n- ${label} #140\n${underline}\n`;
      const catalog = buildFactCatalog(raw);
      assert.ok(catalog.facts.every(fact => fact.type !== "reference_number"), raw);
      assert.equal(validate(raw, annotate(raw, catalog), catalog).status, "PASS", raw);
    }
  }
});

test("non-CommonMark blank lines and CR line endings cannot hide a setext underline", () => {
  const knownPaths = [["PIM"]];
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = `${header}\n- PIM\n  - ${label} #140\n`;
    const catalog = buildFactCatalog(raw, [], { knownPaths });
    const marked = annotate(raw, catalog);
    for (const tail of [
      "     \n    ---\n", "　\n    ---\n", "\f\n    ===\n", " \n    -\n",
      "    ---\r\n", "    ===\rtail\n", "    ↳ 설명\r\n    ---\n",
    ]) {
      const content = `${marked}${tail}`;
      const validation = validate(raw, content, catalog, { knownPaths });
      assert.equal(validation.status, "FAIL", JSON.stringify(content));
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
    }
    for (const tail of ["    \n    ---\n", "\t\n    ===\n"]) {
      const content = `${marked}${tail}`;
      assert.equal(validate(raw, content, catalog, { knownPaths }).status, "PASS", JSON.stringify(content));
    }
  }
});

test("lines that cannot underline a list paragraph preserve labelled references", () => {
  const knownPaths = [["PIM"]];
  for (const label of ["PR", "이슈", "issue"]) {
    const raw = `${header}\n- PIM\n  - ${label} #140\n`;
    const catalog = buildFactCatalog(raw, [], { knownPaths });
    const marked = annotate(raw, catalog);
    for (const tail of ["\n    ---\n", "---\n", "===\n", "    ↳ 변경: 설명\n", "    - - -\n"]) {
      const content = `${marked}${tail}`;
      assert.equal(validate(raw, content, catalog, { knownPaths }).status, "PASS", JSON.stringify(content));
    }
  }
});

test("literal hash prefixes remain plain references when they do not open headings", () => {
  for (const label of ["PR", "이슈", "issue"]) {
    for (const prefix of ["#tag ", "####### ", "문맥 # ", "[Notion] # ", "[Notion] #tag ", "- ", "+ ", "1. "]) {
      const raw = report(`${prefix}${label} #140`);
      const catalog = buildFactCatalog(raw);
      assert.equal(catalog.facts.find(fact => fact.raw === "140").type, "reference_number", raw);
      const marked = annotate(raw, catalog);
      assert.equal(validate(raw, marked, catalog).status, "PASS", raw);
      if (prefix === "[Notion] #tag ") {
        assert.equal(validate(raw, marked.replace("[Notion] ", ""), catalog).status, "PASS");
      }
    }
  }
});

test("references cannot move into multiline Markdown titles, link targets, or HTML bodies", () => {
  for (const label of ["PR ", "이슈 ", "issue ", ""]) {
    const raw = report(`${label}#140`);
    const catalog = buildFactCatalog(raw);
    const ref = `${label}#[[fact:Q0001|140]]`;
    for (const content of [
      `[x]: /url "title\n${ref}\n"`, `[x]: /url 'title\n${ref}\n'`,
      `[x]: /url (title\n${ref}\n)`, `[x]: /url\n"title\n${ref}\n"`,
      `[x]\n(${ref})`, `[x]: /url "title\n- ${ref}\n"`,
      `<a href="/wrong">\n${ref}\n</a>`, `<a href="/wrong">\n\n${ref}\n\n</a>`,
      `<a href="/wrong">\n- ${ref}\n</a>`, `<!-- title\n${ref}\n-->`,
      `\`code\n${ref}\n\``, `_title\n${ref}\n_`,
    ]) {
      const validation = validate(raw, `${header}\n${content}\n`, catalog);
      assert.equal(validation.status, "FAIL", content);
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"), content);
    }
  }
});

test("unsupported markup cannot restore reference promotion through blank lines or section headers", () => {
  for (const label of ["PR ", ""]) {
    const raw = report(`${label}#140`);
    const catalog = buildFactCatalog(raw);
    const ref = `${label}#[[fact:Q0001|140]]`;
    for (const markup of [
      '[x]: /url "title', '<a href="/wrong">', '<!-- title', '[x](\n', '`title',
      '- [other](/url)', '- code_identifier', '- escaped\\text',
    ]) {
      const content = `${header}\n${markup}\n\n${header}\n- ${ref}\n`;
      const validation = validate(raw, content, catalog);
      assert.equal(validation.status, "FAIL", content);
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"), content);
    }
  }
});

test("nested indented code and tabbed layout cannot acquire reference identity", () => {
  const raw = report("PR #140");
  const catalog = buildFactCatalog(raw);
  for (const indent of ["      ", "        ", "  \t  "]) {
    const content = `${header}\n- PIM\n\n${indent}- PR #[[fact:Q0001|140]]\n`;
    assert.equal(validate(raw, content, catalog).status, "FAIL", content);
  }
  const blankParent = `${header}\n-     \n\n      - PR #[[fact:Q0001|140]]\n`;
  assert.equal(validate(raw, blankParent, catalog).status, "FAIL");
});

test("closed report metadata and fenced code preserve later plain reference rewrites", () => {
  const raw = `${header}\n\`\`\`text\nplain code\n\`\`\`\n- [Notion] PR #140\n- 별도 설명\n`;
  const catalog = buildFactCatalog(raw);
  assert.equal(catalog.facts[0].type, "reference_number");
  const content = annotate(raw, catalog).replace("[Notion] PR", "검토 결과 PR").replace("별도 설명", "다른 설명");
  assert.equal(validate(raw, content, catalog).status, "PASS");
  assert.equal(buildFactCatalog("PR #140").facts[0].type, "reference_number");
});

test("list-shaped, over-indented, and incompatible fence lines cannot expose references", () => {
  const tick = "`".repeat(3);
  for (const label of ["PR ", "이슈 ", ""]) {
    const raw = report(`${label}#140`);
    const catalog = buildFactCatalog(raw);
    for (const close of [`- ${tick}`, `+ ${tick}`, `* ${tick}`, `    ${tick}`, `\t${tick}`,
      tick.slice(1), "~~~", `${tick} text`]) {
      const content = `${header}\n${tick}text\n- literal\n${close}\n- ${label}#[[fact:Q0001|140]]\n`;
      const validation = validate(raw, content, catalog);
      assert.equal(validation.status, "FAIL", content);
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
    }
  }
});

test("an outdented list fence cannot pair with a later fence in another container", () => {
  const tick = "`".repeat(3);
  for (const label of ["PR ", ""]) {
    const raw = report(`${label}#140`);
    const catalog = buildFactCatalog(raw);
    for (const prefix of [
      `- ${tick}text\n  literal\n- changed\n  ${tick}\n`,
      `- ${tick}text\n  literal\n-  ${tick}\n  ${tick}\n`,
      `- PIM\n  ${tick}text\n  literal\noutside\n  ${tick}\n`,
    ]) {
      const content = `${header}\n${prefix}- ${label}#[[fact:Q0001|140]]\n`;
      assert.equal(validate(raw, content, catalog).status, "FAIL", content);
    }
    const inside = `${header}\n- ${tick}text\n  - literal\n  - ${tick}\n  - ${label}#[[fact:Q0001|140]]\n`;
    assert.equal(validate(raw, inside, catalog).status, "FAIL", inside);
  }
});

test("valid top-level and list-contained fences preserve following plain references", () => {
  const tick = "`".repeat(3);
  for (const label of ["PR ", "이슈 ", ""]) {
    for (const block of [
      `${tick}text\nplain code\n${tick}\n`,
      `  ${tick}text\nplain code\n${tick}\n`,
      `${tick}\`text\nplain code\n${tick}\`\`\n`,
      `~~~text\nplain code\n~~~~\t\n`,
      `~~~\`text\`\nplain code\n~~~\n`,
      `- ${tick}text\n  plain code\n  ${tick}\n`,
      `- ${tick}text\n  plain code\n  ${tick}\n\n  ~~~text\n  plain code\n  ~~~\n`,
      `+  ~~~text\n   plain code\n      ~~~~\n`,
      `- PIM\n  ${tick}text\n  plain code\n  ${tick}\n`,
      `- PIM\n  - ${tick}text\n    plain code\n    ${tick}\n`,
    ]) {
      const raw = `${header}\n${block}- [Notion] ${label}#140 확인\n- 별도 설명\n`;
      const catalog = buildFactCatalog(raw);
      assert.equal(catalog.facts[0].type, "reference_number", raw);
      const content = annotate(raw, catalog).replace("[Notion] ", "").replace("별도 설명", "추가 설명");
      assert.equal(validate(raw, content, catalog).status, "PASS", raw);
    }
  }
});

test("unsupported fence openers cannot treat a later real opener as a close", () => {
  const tick = "`".repeat(3);
  const raw = report("PR #140");
  const catalog = buildFactCatalog(raw);
  for (const open of [`    ${tick}text`, `\t${tick}text`, `-     ${tick}text`, `${tick}text\`invalid`]) {
    const content = `${header}\n${open}\nliteral\n${tick}\n- PR #[[fact:Q0001|140]]\n`;
    assert.equal(validate(raw, content, catalog).status, "FAIL", content);
  }
});

test("indented headings and their continuations make an unlabelled owner non-terminal", () => {
  for (const indent of ["", "  "]) {
    const raw = `${header}\n${indent}- 진단 범위 (#140)\n`;
    const catalog = buildFactCatalog(raw);
    const marked = annotate(raw, catalog);
    for (const child of [
      `${indent}  ### ticket\n`, `${indent}  ### ticket\n${indent}    작업 설명\n`,
      `${indent}\t### ticket\n`,
    ]) {
      const validation = validate(raw, marked + child, catalog);
      assert.equal(validation.status, "FAIL", child);
      assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
    }
    assert.equal(validate(raw, marked + "## 다음 항목\n- 별도 설명\n", catalog).status, "PASS");
  }
});

test("literal subject names cannot turn a reference marker into an ordinary quantity", () => {
  for (const [source, label] of [
    ["진단 범위 (#140)", "hash_reference"],
    ["진단 범위 (PR #140)", "pull_request"],
    ["진단 범위 (이슈 #140)", "issue"],
  ]) {
    const raw = report(source);
    const catalog = buildFactCatalog(raw);
    const fact = catalog.facts[0];
    const content = report(`${label} [[fact:${fact.id}|140]]`);
    const validation = validate(raw, content, catalog);
    assert.equal(validation.status, "FAIL", label);
    assert.ok(validation.issues.some((issue) => issue.code === "fact_subject_mismatch"));
  }
});

test("hash reference grammar does not absorb identifiers, escapes, paths, or attached units", () => {
  for (const token of [
    "queue#140", "repo/#140", "https://example.test/#140", "\\#140", "##140",
    "#140abc", "#140.5", "#140ms", "#140채널", "#140은색",
  ]) {
    const catalog = buildFactCatalog(report(`원문 ${token} 유지`));
    assert.ok(!catalog.facts.some((fact) => fact.type === "reference_number"), token);
  }
});

test("unlabelled reference markers cannot become Markdown destinations or rich markup", () => {
  const raw = report("진단 범위 (#140)");
  const catalog = buildFactCatalog(raw);
  const ref = "#[[fact:Q0001|140]]";
  for (const line of [
    `[기록](${ref})`, `[기록](<${ref}>)`, `[기록](\n  ${ref}\n)`,
    `[${ref}](https://example.test/)`, `![기록](${ref})`,
    `[기록]: ${ref}`, `[기록]:\n  ${ref}`,
    `[기록](\n  - ${ref}\n)`, `[기록](\n- ${ref}\n)`, `\`${ref}\``,
    `<a href="${ref}">기록</a>`, `<a href="\n  - ${ref}\n">기록</a>`,
    `<a href="\n- ${ref}\n">기록</a>`, `[기록]:\n- ${ref}`,
    `<a href=">\n- ${ref}\n">기록</a>`,
    `[기록](https://example.test/ "제목 )\n- ${ref}\n")`,
    `\`\`\`text\n- ${ref}\n\`\`\``,
  ]) {
    const validation = validate(raw, report(line), catalog);
    assert.equal(validation.status, "FAIL", line);
    assert.ok(validation.issues.some((issue) => issue.code === "fact_subject_mismatch"), line);
  }
});

test("unlabelled reference lists reject complete path and URL tokens for every member", () => {
  const raw = report("진단 범위 (#140·#141)");
  const catalog = buildFactCatalog(raw);
  const first = "#[[fact:Q0001|140]]", second = "#[[fact:Q0002|141]]";
  for (const line of [
    `${first}/foo`, `${first}.md`, `${first}?view=diff`, `${first}#section`,
    `${first}\\foo`, `mailto:${first}`, `https:${first}`, `(${first}).md`,
    `${first}/${second}/foo`, `${first}·${second}.md`, `${first}, ${second}?view=diff`,
  ]) {
    const validation = validate(raw, report(line), catalog);
    assert.equal(validation.status, "FAIL", line);
    for (const factId of ["Q0001", ...(line.includes(second) ? ["Q0002"] : [])]) {
      assert.ok(validation.issues.some((issue) =>
        issue.code === "fact_subject_mismatch" && issue.factId === factId), `${factId}: ${line}`);
    }
  }
});

test("unlabelled references cannot gain labels through punctuation or parent context", () => {
  const raw = report("진단 범위 (#140·#141)");
  const catalog = buildFactCatalog(raw);
  const first = "#[[fact:Q0001|140]]", second = "#[[fact:Q0002|141]]";
  for (const line of [
    `PR: ${first}`, `PR(${first})`, `issue — (${first})`, `이슈：${first}`,
    `PR: (${first}·${second})`, `ISSUE {${first}/${second}}`,
    `${first} (PR)`, `PR:\n  - ${first}`, `issue —\n  - ${first}`,
    `PR:\n\n  - ${first}`, `**PR:**\n  - ${first}`, `P*R*: ${first}`,
    `P\u200dR: ${first}`, `P&#82;: ${first}`, `ＰＲ： ${first}`, `제목\n## PR\n- ${first}`,
    `pull request ${first}`, `ticket ${first}`, `작업 ${first}`,
    `merge request ${first}`, `검토건 ${first}`, `발표노트 ${first}`,
    `ticket:\n  - 진단 범위 (${first}·${second})`,
    `진단 범위 (${first}·${second})\n  - 작업`,
  ]) {
    const validation = validate(raw, report(line), catalog);
    assert.equal(validation.status, "FAIL", line);
    for (const factId of ["Q0001", ...(line.includes(second) ? ["Q0002"] : [])]) {
      assert.ok(validation.issues.some((issue) =>
        issue.code === "fact_subject_mismatch" && issue.factId === factId), `${factId}: ${line}`);
    }
  }
});

test("plain reference bullets retain parentheses, punctuation, lists, and safe parent sections", () => {
  for (const line of [
    "진단 범위 (#140·#141).",
    "진단 범위 #140, #141.",
    "진단 범위 (#140 / #141)은 기록에 연결",
  ]) {
    const raw = `${header}\n- PIM\n  - [Notion] ${line}\n  - 이전 설명\n`;
    const catalog = buildFactCatalog(raw);
    const content = annotate(raw, catalog).replace("[Notion] ", "").replace("이전 설명", "운영 설명을 보강");
    assert.equal(validate(raw, content, catalog).status, "PASS", line);
  }
});

test("reference parents require their content indentation rather than just a deeper marker", () => {
  for (const marker of ["-", "+", "*"]) {
    for (let spacing = 1; spacing <= 4; spacing += 1) {
      const contentIndent = 3 + spacing;
      const raw = `${header}\n- PIM\n  ${marker}${" ".repeat(spacing)}Parent\n`
        + `${" ".repeat(contentIndent)}- 진단 범위 (#140)\n`;
      const catalog = buildFactCatalog(raw);
      assert.deepEqual(catalog.facts[0].semantic.referenceContext,
        ["조현우", "PIM", "Parent", "진단 범위 (#140)"]);
      const marked = annotate(raw, catalog);
      for (let extra = 0; extra <= 3; extra += 1) {
        const nested = marked.replace(`${" ".repeat(contentIndent)}- 진단`,
          `${" ".repeat(contentIndent + extra)}- 진단`);
        assert.equal(validate(raw, nested, catalog).status, "PASS", nested);
      }
      for (let indent = 3; indent < contentIndent; indent += 1) {
        const sibling = marked.replace(`${" ".repeat(contentIndent)}- 진단`,
          `${" ".repeat(indent)}- 진단`);
        const validation = validate(raw, sibling, catalog);
        assert.equal(validation.status, "FAIL", sibling);
        assert.ok(validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
      }
    }
  }
});

test("partial outdents cannot retain a labelled reference's project or category ownership", () => {
  const knownPaths = [["PIM", "Application"]];
  for (const label of ["", "PR ", "이슈 ", "issue "]) {
    const raw = `${header}\n- PIM\n  - Application\n    - 진단 범위 (${label}#140)\n`;
    const catalog = buildFactCatalog(raw, [], { knownPaths });
    const marked = annotate(raw, catalog);
    assert.equal(validate(raw, marked, catalog, { knownPaths }).status, "PASS", label);
    for (const prefix of ["", "   - 다른 설명\n", "   ### 다른 제목\n"]) {
      const moved = marked.replace("    - 진단", `${prefix}   - 진단`);
      assert.equal(validate(raw, moved, catalog, { knownPaths }).status, "FAIL", moved);
    }

    const projectRaw = `${header}\n-   PIM\n    - 진단 범위 (${label}#140)\n`;
    const projectPaths = [["PIM"]];
    const projectCatalog = buildFactCatalog(projectRaw, [], { knownPaths: projectPaths });
    const outside = annotate(projectRaw, projectCatalog).replace("    - 진단", "  - 진단");
    assert.equal(validate(projectRaw, outside, projectCatalog, { knownPaths: projectPaths }).status,
      "FAIL", outside);
  }
});

test("fences in a partially outdented container cannot restore stale category ownership", () => {
  const knownPaths = [["PIM", "Application"]];
  const tick = "`".repeat(3);
  for (const label of ["", "PR ", "이슈 "]) {
    const raw = `${header}\n- PIM\n  - Application\n    - 진단 범위 (${label}#140)\n`;
    const catalog = buildFactCatalog(raw, [], { knownPaths });
    for (const marker of ["", "- "]) {
      const contentIndent = marker ? 5 : 3;
      const block = `   ${marker}${tick}text\n${" ".repeat(contentIndent)}literal\n`
        + `${" ".repeat(contentIndent)}${tick}\n`;
      const moved = annotate(raw, catalog).replace("    - 진단", `${block}   - 진단`);
      assert.equal(validate(raw, moved, catalog, { knownPaths }).status, "FAIL", moved);
    }
  }
});

test("partial outdent sources retain quantity grammar and their canonical round trip", () => {
  for (const label of ["", "PR ", "이슈 "]) {
    const raw = `${header}\n- PIM\n  - Parent\n   - 진단 범위 (${label}#140)\n`;
    const catalog = buildFactCatalog(raw);
    assert.ok(catalog.facts.every(fact => fact.type !== "reference_number"), label);
    assert.equal(validate(raw, annotate(raw, catalog), catalog).status, "PASS", label);
  }
});

test("proper sibling outdents preserve reference promotion after nested lists", () => {
  for (const label of ["", "PR ", "이슈 "]) {
    for (const indent of [0, 2]) {
      const raw = `${header}\n- PIM\n  - Parent\n    - 이전 설명\n`
        + `${" ".repeat(indent)}- 진단 범위 (${label}#140)\n`;
      const catalog = buildFactCatalog(raw);
      assert.equal(catalog.facts[0].type, "reference_number", raw);
      assert.equal(validate(raw, annotate(raw, catalog), catalog).status, "PASS", raw);
    }
  }
});

test("ambiguous source contexts retain the original quantity grammar and canonical round trip", () => {
  for (const line of ["[기록](#140)", "#140/foo", "PR: #140", "issue — (#140)"]) {
    const raw = report(line);
    const catalog = buildFactCatalog(raw);
    if (line.startsWith("[") || line.includes("/foo")) {
      assert.ok(catalog.facts.every((fact) => fact.type !== "reference_number"), line);
    }
    assert.equal(validate(raw, annotate(raw, catalog), catalog).status, "PASS", line);
  }
});

test("unlabelled reference context cannot be omitted, forged, or upgraded in a sealed catalog", () => {
  const raw = report("진단 범위 (#140)");
  const original = buildFactCatalog(raw);
  for (const mutation of [
    fact => { delete fact.semantic.referenceContext; },
    fact => { fact.semantic.referenceContext = ["조현우", "ticket #140"]; },
    fact => { delete fact.subject; },
    fact => { fact.subject = ""; },
    fact => { fact.sourceLocation.start += 1; },
    fact => { fact.sourceLocation.line += 1; },
    fact => { fact.subject = "pull_request"; fact.semantic.referenceKind = "pull_request"; },
  ]) {
    const catalog = JSON.parse(JSON.stringify(original));
    mutation(catalog.facts[0]);
    catalog.catalogHash = hashObject({ schemaVersion: catalog.schemaVersion, facts: catalog.facts });
    const content = report("진단 범위 (#[[fact:Q0001|140]])");
    const validation = validate(raw, content, catalog);
    assert.equal(validation.status, "FAIL");
    assert.ok(validation.issues.some(issue => issue.code === "fact_evidence_mismatch"));
  }
});

test("only an exact branded projection permits code-owned regrouping of a bound reference clause", () => {
  const raw = `${header}\n- PIM\n  - 원문 분류\n    - 진단 범위 (#140)\n`;
  const knownPaths = [["PIM"]];
  const catalog = buildFactCatalog(raw, [], { knownPaths });
  const content = `${header}\n- PIM\n  - 보고서 구성\n    - 진단 범위 (#[[fact:Q0001|140]])\n`;
  assert.equal(validate(raw, content, catalog, { knownPaths }).status, "FAIL");
  const projection = value => createFactContextProjection(value, {
    catalogHash: catalog.catalogHash, sourceRecordsHash: "a".repeat(64), profile: "team_summary_v1",
  });
  const proof = projection(content);
  assert.equal(validate(raw, content, catalog, { knownPaths, factContextProjection: proof }).status, "PASS");
  for (const factContextProjection of [true, {}, JSON.parse(JSON.stringify(proof))]) {
    assert.equal(validate(raw, content, catalog, { knownPaths, factContextProjection }).status, "FAIL");
  }
  const changed = content.replace("진단 범위", "ticket");
  assert.equal(validate(raw, changed, catalog, { knownPaths, factContextProjection: proof }).status, "FAIL");
  const retyped = `${header}\n- PIM\n  - 보고서 구성\n    - PR #[[fact:Q0001|140]]\n`;
  assert.equal(validate(raw, retyped, catalog, { knownPaths, factContextProjection: projection(retyped) }).status, "FAIL");
});

test("measurements, requirements, and ordinary counts still bind their source subjects", () => {
  for (const [source, from, to] of [
    ["restart 약 17초에서 약 9.5초로 단축", "restart", "boot"],
    ["요구 4·5 확인", "요구", "요구사항"],
    ["정확 키 단정 6곳 점검", "정확 키 단정", "다른 키 단정"],
    ["16개 센서 점검", "센서", "파일"],
    ["queue depth 140", "queue depth ", "진단 범위 #"],
  ]) {
    const raw = report(source);
    const catalog = buildFactCatalog(raw);
    const output = annotate(raw, catalog).replace(from, to);
    const validation = validate(raw, output, catalog);
    assert.equal(validation.status, "FAIL", `${from} -> ${to}`);
    assert.ok(validation.issues.some((issue) => issue.code === "fact_subject_mismatch"));
  }
});

test("grouped Korean counts stay one fact while preserving subject and target checks", () => {
  const raw = report("합성 로그가 12,345행에 도달하고 시험판은 6,789행을 회전");
  const catalog = buildFactCatalog(raw);
  assert.deepEqual(catalog.facts.map(({ raw: value, type, semantic }) =>
    [value, type, semantic.quantity]), [
    ["12,345", "counted_quantity", 12345],
    ["6,789", "counted_quantity", 6789],
  ]);

  const annotated = annotate(raw, catalog);
  assert.equal(validate(raw, annotated, catalog).status, "PASS");
  for (const changed of [
    annotated.replace("합성 로그", "다른 로그"),
    annotated.replace("6,789]]행", "6,789]]바이트"),
  ]) {
    const validation = validate(raw, changed, catalog);
    assert.equal(validation.status, "FAIL");
    assert.ok(validation.issues.some((issue) => issue.code === "fact_subject_mismatch"));
  }
});

test("grouped supported units stay inside one marker and reject value or unit changes", () => {
  for (const value of ["1,234개", "1,234초", "1,234시간", "1,234ms", "1,234.5Mbps"]) {
    const raw = report(`합성 측정값 ${value}`);
    const catalog = buildFactCatalog(raw);
    assert.deepEqual(catalog.facts.map(({ type, raw: surface }) => [type, surface]),
      [["measured_quantity", value]], value);
    const annotated = annotate(raw, catalog);
    assert.equal(validate(raw, annotated, catalog).status, "PASS", value);

    for (const changed of [
      annotated.replace("1,234", "1,235"),
      annotated.replace(/(?:개|초|시간|ms|Mbps)\]\]/, "Hz]]"),
    ]) {
      const validation = validate(raw, changed, catalog);
      assert.equal(validation.status, "FAIL", value);
      assert.ok(validation.issues.some((issue) =>
        ["fact_value_mismatch", "unmarked_protected_fact"].includes(issue.code)), value);
    }
  }
});

test("grouped Korean quantities preserve earlier numeric token boundaries", () => {
  const cases = [
    ["1,234개", [["measured_quantity", "1,234개"]]],
    ["1,234 항목", [["counted_quantity", "1,234"]]],
    ["1,234개 항목", [["counted_quantity", "1,234개"]]],
    ["1,234,567행", [["counted_quantity", "1,234,567"]]],
    ["2/1,234개", [["protected_token", "2/1"], ["measured_quantity", "234개"]]],
    ["1,234/5,678개", [
      ["quantity", "1"], ["protected_token", "234/5"], ["measured_quantity", "678개"],
    ]],
    ["v2.1,234개", [["protected_token", "v2.1"], ["measured_quantity", "234개"]]],
    ["id2,345개", [["protected_token", "id2"], ["measured_quantity", "345개"]]],
    ["baseline+1,234ms", [["quantity", "1"], ["measured_quantity", "234ms"]]],
    ["baseline+12,345.6MB", [["quantity", "12"], ["measured_quantity", "345.6MB"]]],
    ["base+12ms", [["measured_quantity", "+12ms"]]],
    ["2h1,234ms", [["measured_quantity", "234ms"]]],
  ];
  for (const [value, expected] of cases) {
    const raw = report(`합성 ${value}`);
    const catalog = buildFactCatalog(raw);
    assert.deepEqual(catalog.facts.map(({ type, raw: surface }) => [type, surface]), expected, value);
    assert.equal(validate(raw, annotate(raw, catalog), catalog).status, "PASS", value);
  }
});

test("sealed split-count catalogs revalidate while rebuilt catalogs use one grouped fact", () => {
  const raw = report("합성 로그 12,345행 저장");
  const first = raw.indexOf("12");
  const second = raw.indexOf("345");
  const facts = [
    { id: "Q0001", type: "quantity", raw: "12", semantic: { normalized: "12" },
      subject: "합성 로그", sourceLocation: { start: first, end: first + 2, line: 3, column: 8 },
      sourceExcerpt: "합성 로그 12,345행 저장", allowedNormalizations: [] },
    { id: "Q0002", type: "counted_quantity", raw: "345", semantic: { quantity: 345 },
      subject: "합성 로그 12", target: "행",
      sourceLocation: { start: second, end: second + 3, line: 3, column: 11 },
      sourceExcerpt: "합성 로그 12,345행 저장", allowedNormalizations: [] },
  ];
  const payload = { schemaVersion: 1, facts };
  const sealed = { ...payload, catalogHash: hashObject(payload) };
  const oldAnnotated = report("합성 로그 [[fact:Q0001|12]],[[fact:Q0002|345]]행 저장");

  assert.equal(validate(raw, oldAnnotated, sealed).status, "PASS");
  assert.deepEqual(buildFactCatalog(raw).facts.map(({ id, raw: value }) => [id, value]),
    [["Q0001", "12,345"]]);

  const unrelatedRaw = report("첫 합성값 12\n- 다른 합성값 345");
  const unrelatedCatalog = buildFactCatalog(unrelatedRaw);
  const fabricated = report("합성 로그 [[fact:Q0001|12]],[[fact:Q0002|345]]행 저장");
  const fabricatedValidation = validate(unrelatedRaw, fabricated, unrelatedCatalog);
  assert.equal(fabricatedValidation.status, "FAIL");
  assert.ok(fabricatedValidation.issues.some((issue) =>
    issue.code === "unmarked_protected_fact" && issue.value === "12,345"));

  const changed = oldAnnotated.replace("|345]]", "|346]]");
  assert.equal(validate(raw, changed, sealed).status, "FAIL");

  const legacyCatalog = (line, entries) => {
    const source = report(line);
    let cursor = source.indexOf(line);
    const legacyFacts = entries.map((entry, index) => {
      const start = source.indexOf(entry.raw, cursor);
      cursor = start + entry.raw.length;
      return {
        id: `Q${String(index + 1).padStart(4, "0")}`,
        type: entry.type,
        raw: entry.raw,
        semantic: entry.semantic,
        subject: entry.subject,
        ...(entry.target ? { target: entry.target } : {}),
        sourceLocation: { start, end: cursor, line: 3, column: start - source.lastIndexOf("\n", start) },
        sourceExcerpt: line,
        allowedNormalizations: [],
      };
    });
    const legacyPayload = { schemaVersion: 1, facts: legacyFacts };
    return { source, catalog: { ...legacyPayload, catalogHash: hashObject(legacyPayload) } };
  };
  const cases = [
    ["합성 1,234개 항목 점검", "합성 [[fact:Q0001|1]],[[fact:Q0002|234개]] 항목 점검", "1,234개", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성" },
      { type: "counted_quantity", raw: "234개", semantic: { quantity: 234 }, subject: "항목" },
    ]],
    ["합성 -1,234행 저장", "합성 [[fact:Q0001|-1]],[[fact:Q0002|234]]행 저장", "-1,234", [
      { type: "quantity", raw: "-1", semantic: { normalized: "-1" }, subject: "합성" },
      { type: "counted_quantity", raw: "234", semantic: { quantity: 234 }, subject: "합성 -1", target: "행" },
    ]],
    ["합성 1,234.5회 점검", "합성 [[fact:Q0001|1]],[[fact:Q0002|234.5회]] 점검", "1,234.5회", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성" },
      { type: "counted_quantity", raw: "234.5회", semantic: { quantity: 234.5 }, subject: "점검" },
    ]],
    ["합성 1,234,567행 저장", "합성 [[fact:Q0001|1]],[[fact:Q0002|234]],[[fact:Q0003|567]]행 저장", "1,234,567", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성" },
      { type: "quantity", raw: "234", semantic: { normalized: "234" }, subject: "합성 1" },
      { type: "counted_quantity", raw: "567", semantic: { quantity: 567 }, subject: "합성 1,234", target: "행" },
    ]],
    ["합성 1,234 개 항목 점검", "합성 [[fact:Q0001|1]],[[fact:Q0002|234 개]] 항목 점검", "1,234 개", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성" },
      { type: "counted_quantity", raw: "234 개", semantic: { quantity: 234 }, subject: "항목" },
    ]],
    ["합성 1,234 항목 점검", "합성 [[fact:Q0001|1]],[[fact:Q0002|234]] 항목 점검", "1,234", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성" },
      { type: "counted_quantity", raw: "234", semantic: { quantity: 234 }, subject: "항목" },
    ], "항목"],
    ["합성 항목 1,234개", "합성 항목 [[fact:Q0001|1]],[[fact:Q0002|234개]]", "1,234개", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성 항목" },
      { type: "measured_quantity", raw: "234개", semantic: { normalized: "234개" }, subject: "합성 항목 1" },
    ]],
    ["합성 항목 1,234초", "합성 항목 [[fact:Q0001|1]],[[fact:Q0002|234초]]", "1,234초", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성 항목" },
      { type: "measured_quantity", raw: "234초", semantic: { normalized: "234초" }, subject: "합성 항목 1" },
    ]],
    ["합성 항목 1,234시간", "합성 항목 [[fact:Q0001|1]],[[fact:Q0002|234시간]]", "1,234시간", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성 항목" },
      { type: "measured_quantity", raw: "234시간", semantic: { normalized: "234시간" }, subject: "합성 항목 1" },
    ]],
    ["합성 항목 1,234.5Mbps", "합성 항목 [[fact:Q0001|1]],[[fact:Q0002|234.5Mbps]]", "1,234.5Mbps", [
      { type: "quantity", raw: "1", semantic: { normalized: "1" }, subject: "합성 항목" },
      { type: "measured_quantity", raw: "234.5Mbps", semantic: { normalized: "234.5mbps" }, subject: "합성 항목 1" },
    ]],
  ];
  for (const [line, annotatedLine, groupedRaw, entries, changedNoun] of cases) {
    const fixture = legacyCatalog(line, entries);
    const archived = report(annotatedLine);
    assert.equal(validate(fixture.source, archived, fixture.catalog).status, "PASS", line);
    assert.deepEqual(buildFactCatalog(fixture.source).facts.map(({ raw: value }) => value), [groupedRaw], line);
    if (changedNoun) {
      const validation = validate(fixture.source, archived.replace(changedNoun, "다른 항목"), fixture.catalog);
      assert.equal(validation.status, "FAIL", line);
      assert.ok(validation.issues.some((issue) => issue.code === "fact_subject_mismatch"), line);
    }
  }
});

test("sealed legacy hash-number quantities keep their original subject and target rules", () => {
  for (const [line, legacy] of [
    ["[Notion] 기록 #140", { type: "quantity", subject: "[Notion] 기록 #" }],
    ["[Notion] 기록 #140은", { type: "counted_quantity", subject: "[Notion] 기록 #", target: "은" }],
    ["[Notion] 기록 #140 진단", { type: "counted_quantity", subject: "진단" }],
  ]) {
    const raw = report(line);
    // A stored catalog owns the old classification; it must not be rebuilt or
    // silently upgraded when a later scanner recognizes new reference syntax.
    const catalog = buildFactCatalog(raw);
    const fact = catalog.facts.find((candidate) => candidate.raw === "140");
    Object.assign(fact, legacy, { semantic: { normalized: "140" } });
    catalog.catalogHash = hashObject({ schemaVersion: catalog.schemaVersion, facts: catalog.facts });
    const saved = JSON.stringify(catalog);
    const original = annotate(raw, catalog);
    assert.equal(validate(raw, original, catalog).status, "PASS", line);
    const changed = legacy.subject === "진단"
      ? original.replace("진단", "완료")
      : original.replace("기록", "다른 기록");
    assert.equal(validate(raw, changed, catalog).status, "FAIL", line);
    assert.equal(JSON.stringify(catalog), saved);
  }
});

test("unlabelled reference markers retain project ownership", () => {
  const knownPaths = [["PIM"], ["WirelessLan"]];
  const raw = `${header}\n- PIM\n  - 진단 범위 (#140)\n- WirelessLan\n  - 문서 정리\n`;
  const catalog = buildFactCatalog(raw, [], { knownPaths });
  const original = annotate(raw, catalog);
  assert.equal(validate(raw, original, catalog, { knownPaths }).status, "PASS");
  const moved = `${header}\n- PIM\n  - 문서 정리\n- WirelessLan\n  - 진단 범위 (#[[fact:Q0001|140]])\n`;
  const validation = validate(raw, moved, catalog, { knownPaths });
  assert.equal(validation.status, "FAIL");
  assert.ok(validation.issues.some((issue) => issue.code === "fact_section_mismatch"));
});
