const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert");
const fixture = require("./fixtures/report-fact-incidents.json");
const { hasNonOverridableV2Issue } = require("../../index");
const { buildFactCatalog } = require("../fact-catalog");
const {
  annotateFactReferences,
  expandFactReferences,
} = require("../fact-references");
const { validateAnnotatedReport } = require("../fact-validator");
const { hashObject } = require("../report-artifact");

function baseOptions() {
  return {
    attemptId: "11111111-1111-4111-8111-111111111111",
    meetingDate: "2026-08-26",
    reportDepth: 3,
    snapshotHash: "fixture-snapshot-hash",
    snapshotPath: "/fixture/report.snapshot.json",
    sectionHeader: '#### <span style="color:blue">조현우</span>',
  };
}

test("Git word-diff regex character ranges are syntax, while nearby measurements stay protected", () => {
  const { sectionHeader } = baseOptions();
  for (const option of [
    "--word-diff-regex='[0-9a-f]+|[^0-9a-f]'",
    '--word-diff-regex "[a-zA-Z0-9]+|[^A-F0-9]"',
  ]) {
    const raw = `${sectionHeader}\n- 비교: \`git diff ${option}\` 그리고 \`current=-9 A\` 측정\n`;
    const catalog = buildFactCatalog(raw);
    assert.deepStrictEqual(catalog.facts.map(fact => fact.raw), ["-9 A"]);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    assert.ok(annotated.includes(option));
    assert.strictEqual(validateAnnotatedReport(raw, annotated, catalog, baseOptions()).validation.status, "PASS");
    const unmarked = validateAnnotatedReport(raw, raw, catalog, baseOptions()).validation;
    assert.deepStrictEqual(unmarked.issues.map(({ code, value }) => [code, value]), [
      ["unmarked_protected_fact", "-9 A"],
    ]);
  }

  for (const line of [
    "비교: `[0-9a-f]`",
    "비교: `git diff --word-diff-regex='[0-9a-f]`",
    "비교: `git diff --word-diff-regex='[30fps]'`",
  ]) {
    const raw = `${sectionHeader}\n- ${line}\n`;
    const catalog = buildFactCatalog(raw);
    const unmarked = validateAnnotatedReport(raw, raw, catalog, baseOptions()).validation;
    assert.ok(unmarked.issues.some(issue => issue.code === "unmarked_protected_fact"), line);
  }
});

test("a catalog sealed when regex character ranges were still facts can be validated again", () => {
  const { catalogHash: _hash, ...payload } = JSON.parse(JSON.stringify(
    // The same text under another option name of equal length gives the facts of that time.
    buildFactCatalog(`${baseOptions().sectionHeader}\n- 비교: \`git diff --word-diff-regey='[0-9a-f]+'\` 확인\n`)
  ).replaceAll("--word-diff-regey", "--word-diff-regex"));
  const catalog = { ...payload, catalogHash: hashObject(payload) };
  assert.ok(catalog.facts.length > 0);
  const raw = `${baseOptions().sectionHeader}\n- 비교: \`git diff --word-diff-regex='[0-9a-f]+'\` 확인\n`;
  assert.equal(buildFactCatalog(raw).facts.length, 0);
  const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
  assert.deepEqual(validateAnnotatedReport(raw, annotated, catalog, baseOptions()).validation.issues, []);
});

test('a unit name the source itself puts after a marked value is not a new measurement', () => {
  const validate = (raw, annotated, catalog) => validateAnnotatedReport(raw,annotated,catalog,baseOptions()).validation;
  const prepare = lines => {
    const raw = [baseOptions().sectionHeader,...lines.map(line=>`- ${line}`),''].join('\n');
    const catalog = buildFactCatalog(raw);
    return {raw,catalog,annotated:expandFactReferences(annotateFactReferences(raw,catalog),catalog)};
  };
  for (const [line, value, unit] of [
    ['가상 모듈 2.3.0.40 fps 표를 고친다','2.3.0.40',' fps'],
    ['가상 레지스터 `0x0552 bits 3:1` 값을 읽는다','0x0552',' bits'],
  ]) {
    const {raw,catalog,annotated} = prepare([line]);
    assert.ok(annotated.includes(`|${value}]]${unit}`),annotated);
    assert.equal(validate(raw,annotated,catalog).status,'PASS',line);
    // Another unit, a unit the source does not have, and a longer source word stay blocked.
    assert.equal(validate(raw,annotated.replace(`]]${unit}`,']] ms'),catalog).status,'FAIL',line);
    for (const other of [line.replace(unit,''),line.replace(unit,`${unit}et`)]) {
      const source = prepare([other]);
      const changed = source.annotated.replace(new RegExp(`\\|${value}\\]\\](?:${unit}et)?`),`|${value}]]${unit}`);
      assert.notEqual(changed,source.annotated);
      assert.ok(validate(source.raw,changed,source.catalog).issues
        .some(issue=>issue.code==='unmarked_protected_fact'),other);
    }
  }
  // A compound unit must end where the source ends it: neither cut short nor extended.
  for (const [source, output] of [
    ['MB/s','MB'],['V·A','V'],['mm^2','mm'],['bits-per-lane','bits'],['MB / s','MB'],
    ['MB','MB/프레임'],['mm','mm^2'],['fps','fps / W'],['MB / 프레임','MB / 채널'],['MB / 프레임','MB /'],
  ]) {
    const {raw,catalog,annotated} = prepare([`가상 판 0x0552 ${source} 표`]);
    assert.equal(validate(raw,annotated,catalog).status,'PASS',source);
    const changed = annotated.replace(/\]\] .* 표/,`]] ${output} 표`);
    assert.notEqual(changed,annotated);
    assert.ok(validate(raw,changed,catalog).issues
      .some(issue=>issue.code==='unmarked_protected_fact'),`${source} -> ${output}`);
  }
  // Emphasis and sentence punctuation around the unit are not part of it.
  for (const [end, output] of [['','</u>'],['','.'],[', 이후 확인',''],[' (가상)',''],['','**']]) {
    const {raw,catalog,annotated} = prepare([`가상 판 0x0552 MB/s${end}`]);
    const changed = annotated.replace(/\]\] MB\/s.*/,`]] MB/s${output}`);
    assert.notEqual(changed,annotated);
    assert.deepEqual(validate(raw,changed,catalog).issues
      .filter(issue=>issue.code==='unmarked_protected_fact'),[],`${end} -> ${output}`);
  }
  // The words must follow the marker's own source position, not another copy of the same value.
  const {raw,catalog,annotated} = prepare(['가상 묶음 2.3.0.40 배포','가상 모듈 2.3.0.40 fps 표']);
  assert.equal(validate(raw,annotated,catalog).status,'PASS');
  assert.ok(validate(raw,annotated.replace(']] 배포',']] fps 배포'),catalog).issues
    .some(issue=>issue.code==='unmarked_protected_fact'));
});

test('marked device identifiers followed by unit names do not invent measurements from identifier digits', () => {
  for (const identifier of ['MAX9296','AR0234','board_rev2']) {
    const raw = `${baseOptions().sectionHeader}\n- ${identifier} fps 상한 유지\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = expandFactReferences(annotateFactReferences(raw,catalog),catalog);
    assert.equal(validateAnnotatedReport(raw,annotated,catalog,baseOptions()).validation.status,'PASS');
    for (const changed of [annotated.replace(identifier,identifier+'9'),annotated.replace(' fps',' 30 fps')]) {
      assert.equal(validateAnnotatedReport(raw,changed,catalog,baseOptions()).validation.status,'FAIL');
    }
  }
});

test("marked tokens followed by PASS do not invent a test count from their trailing digits", () => {
  for (const line of [
    "검증: jq 1.6·1.7.1 PASS", "검증: jq 1.12 PASS", "검증: jq 0.5 PASS, FAIL 0",
    "검증: route 192.168.0.0/24 PASS", "검증: v2 PASS", "검증: AR0234 PASS",
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- ${line}\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    const { validation } = validateAnnotatedReport(raw, annotated, catalog, baseOptions());
    assert.strictEqual(validation.status, "PASS", `${line}: ${JSON.stringify(validation.issues)}`);
    const counted = validateAnnotatedReport(raw, annotated.replace(/(\[\[fact:T\d{4}\|[^\r\n]*?PASS\]\])/, "3 $1"), catalog, baseOptions()).validation;
    assert.strictEqual(counted.status, "FAIL", line);
  }
  for (const [line, from, to] of [
    ["검증: jq 1.7.1 PASS", "|1.7.1]]", "|1.7.1]]3"], ["30fps PASS", "|30fps]]", "|30fps]]3"],
    ["4K PASS", "|4K]]", "|4K]]3"], ["결과 PASS", "결과", "결과_3"], ["결과 -x PASS", "-x", "-x3"],
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- ${line}\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    const attached = validateAnnotatedReport(raw, annotated.replace(from, to), catalog, baseOptions()).validation;
    assert.strictEqual(attached.status, "FAIL", to);
    assert.ok(attached.issues.some((issue) => issue.code === "unmarked_protected_fact"), to);
  }
  {
    const raw = `${baseOptions().sectionHeader}\n- jq 1.7.1 PASS\n- jq 1.7.1 PASS\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    assert.strictEqual(validateAnnotatedReport(raw, annotated, catalog, baseOptions()).validation.status, "PASS");
  }
  // An allowed marker-surface normalization does not turn the version into a test count either.
  const raw = `${baseOptions().sectionHeader}\n- jq 1.7.1 PASS\n`;
  const catalog = buildFactCatalog(raw);
  const normalized = expandFactReferences(annotateFactReferences(raw, catalog), catalog).replace("|1.7.1]]", "|v1.7.1]]");
  const { validation } = validateAnnotatedReport(raw, normalized, catalog, baseOptions());
  assert.strictEqual(validation.status, "PASS", JSON.stringify(validation.issues));
});

test("schema v2 quantity meaning is invariant under underline markup", () => {
  const raw = `${baseOptions().sectionHeader}\n- 1080p는 30 유지\n`;
  const catalog = buildFactCatalog(raw);
  const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
  for (const line of [annotated, annotated.replace(/- (.+)/, '- <u>$1</u>')]) {
    const { validation } = validateAnnotatedReport(raw, line, catalog, baseOptions());
    assert.strictEqual(validation.status, "PASS", JSON.stringify(validation.issues));
  }
  const changed = annotated.replace("|30]]", "|60]]");
  assert.strictEqual(validateAnnotatedReport(raw, changed, catalog, baseOptions()).validation.status, "FAIL");
});

test("named software versions bind the product instead of following Korean prose", () => {
  for (const [product, version, sourceTail, outputTail] of [
    ["GLIBC", "2.33", "바이너리 차단", "비호환 바이너리 차단"],
    ["wpa_supplicant", "2.12", "리베이스", "리베이스와 ftpcmd 이관"],
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- ${product} ${version} ${sourceTail}\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    const rewritten = annotated.replace(sourceTail, outputTail);
    assert.strictEqual(validateAnnotatedReport(raw, rewritten, catalog, baseOptions()).validation.status, "PASS");
    const versionFact = catalog.facts.find(fact => fact.raw === version);
    const altered = rewritten.replace(`|${version}]]`, '|9.99]]');
    assert.strictEqual(validateAnnotatedReport(raw, altered, catalog, baseOptions()).validation.status, "FAIL");
    const otherProduct = `${baseOptions().sectionHeader}\n- other_product [[fact:${versionFact.id}|${version}]] ${outputTail}\n`;
    assert.ok(validateAnnotatedReport(raw, otherProduct, catalog, baseOptions()).validation.issues.some(issue => issue.code === "fact_subject_mismatch"));
  }
});

test("named software versions protect complete prerelease and build suffixes", () => {
  for (const version of ['2.12-rc1','2.12b','2.12+build.7','v2.12-rc.1+build.7']) {
    for (const product of ['GLIBC','wpa_supplicant']) {
      const raw = `${baseOptions().sectionHeader}\n- ${product} ${version} 적용\n`;
      const catalog = buildFactCatalog(raw);
      assert.deepStrictEqual(catalog.facts.map(fact=>fact.raw),[version]);
      const annotated = expandFactReferences(annotateFactReferences(raw,catalog),catalog);
      const valid = validateAnnotatedReport(raw,annotated,catalog,baseOptions());
      assert.strictEqual(valid.validation.status,'PASS',JSON.stringify(valid.validation.issues));
      for (const altered of ['2.12','2.12-rc2','2.12c','2.12+build.8']) {
        const changed = annotated.replace(`|${version}]]`,`|${altered}]]`);
        assert.strictEqual(validateAnnotatedReport(raw,changed,catalog,baseOptions()).validation.status,'FAIL',`${version} -> ${altered}`);
      }
      const changedProduct = annotated.replace(product,'other_product');
      assert.ok(validateAnnotatedReport(raw,changedProduct,catalog,baseOptions()).validation.issues.some(issue=>issue.code==='fact_subject_mismatch'));
    }
  }
});

test("slash-separated complete versions do not create a phantom unmarked ratio", () => {
  for (const [range, mutations] of [
    ["0.6.5/0.6.6", ["0.6.5/0.6.7"]],
    ["0.6.5-rc1/0.6.6+build.7", [
      "0.6.5-rc2/0.6.6+build.7",
      "0.6.5-rc1/0.6.6+build.8",
    ]],
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- [Notion] wlan-proc ${range} 기능검증\n`;
    const catalog = buildFactCatalog(raw);
    assert.ok(catalog.facts.some((fact) => fact.raw === range), range);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    const valid = validateAnnotatedReport(raw, annotated, catalog, baseOptions());
    assert.strictEqual(valid.validation.status, "PASS", JSON.stringify(valid.validation.issues));

    for (const mutation of mutations) {
      const changed = annotated.replace(range, mutation);
      assert.strictEqual(
        validateAnnotatedReport(raw, changed, catalog, baseOptions()).validation.status,
        "FAIL",
        `${range} -> ${mutation}`
      );
    }
  }
});

test("IPv4 CIDR source round trips do not create a phantom unmarked ratio", () => {
  for (const line of [
    "route 192.168.0.0/24",
    "route 10.0.0.0/8",
    "route 172.16.0.0 / 12",
    "route 0.0.0.0/0",
    "route 255.255.255.255/32",
    "↳ 검증: 수정 전: `{ 192.168.0.5, 192.168.0.0/24 }` → `conflicting intervals` LOAD-FAIL.",
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- ${line}\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    const result = validateAnnotatedReport(raw, annotated, catalog, baseOptions());
    assert.strictEqual(result.cleanContent, raw);
    assert.strictEqual(result.validation.status, "PASS", JSON.stringify(result.validation.issues));
  }
});

test("stored split IPv4 CIDR markers remain valid without rebuilding their catalog", () => {
  const raw = `${baseOptions().sectionHeader}\n- route 192.168.0.0/24\n`;
  const catalog = { schemaVersion: 1, facts: [
    { id: "V0142", type: "protected_token", raw: "192.168.0.0", allowedNormalizations: [] },
    { id: "Q0276", type: "quantity", raw: "24", allowedNormalizations: [] },
  ] };
  const annotated = `${baseOptions().sectionHeader}\n- route [[fact:V0142|192.168.0.0]]/[[fact:Q0276|24]]\n`;
  const result = validateAnnotatedReport(raw, annotated, catalog, baseOptions());
  assert.strictEqual(result.cleanContent, raw);
  assert.strictEqual(result.validation.status, "PASS", JSON.stringify(result.validation.issues));
});

test("IPv4 CIDR address and prefix mutations remain non-overridable", () => {
  const raw = `${baseOptions().sectionHeader}\n- route 192.168.0.0/24\n`;
  const catalog = buildFactCatalog(raw);
  const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
  for (const changed of [
    annotated.replace("|192.168.0.0]]", "|192.168.1.0]]"),
    annotated.replace("|24]]", "|16]]"),
    annotated.replace("|24]]", "|240]]"),
  ]) {
    assert.notStrictEqual(changed, annotated);
    const validation = validateAnnotatedReport(raw, changed, catalog, baseOptions()).validation;
    assert.ok(validation.issues.some(issue => issue.code === "fact_value_mismatch"));
    assert.strictEqual(hasNonOverridableV2Issue(validation), true);
  }
  for (const changed of [
    annotated.replace(/\[\[fact:V\d{4}\|192\.168\.0\.0\]\]/, "192.168.1.0"),
    annotated.replace(/\[\[fact:Q\d{4}\|24\]\]/, "16"),
    annotated.replace("|24]]", "|24]]0"),
  ]) {
    assert.notStrictEqual(changed, annotated);
    const validation = validateAnnotatedReport(raw, changed, catalog, baseOptions()).validation;
    assert.ok(validation.issues.some(issue => issue.code === "unmarked_protected_fact"));
    assert.strictEqual(hasNonOverridableV2Issue(validation), true);
  }
});

test("standalone decimal ratios and ratios crossing a marker stay protected", () => {
  for (const ratio of ["0.0/24", "62.5/100", "-5/+8"]) {
    const raw = `${baseOptions().sectionHeader}\n- ratio ${ratio}\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    assert.strictEqual(validateAnnotatedReport(raw, annotated, catalog, baseOptions()).validation.status, "PASS");
    const unmarked = validateAnnotatedReport(raw, raw, catalog, baseOptions()).validation;
    assert.ok(unmarked.issues.some(issue => issue.code === "unmarked_protected_fact" && issue.value === ratio));
  }
  assertPartialMarkerRejected("ratio 62.5", "ratio [[fact:V0001|62.5]]/100", "62.5/100");
});

test("slash numeric lists with one shared unit round trip as one owned fact", () => {
  for (const measurement of ["40/80 MHz", "40 / 80 MHz", "40\t/\t80 MHz"]) {
    const raw = `${baseOptions().sectionHeader}\n- 채널 폭 ${measurement}\n`;
    const catalog = buildFactCatalog(raw);
    const fact = catalog.facts.find(candidate => candidate.raw === measurement);
    assert.equal(fact?.type, "measured_quantity", measurement);

    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    const highlighted = annotated.replace(/^- (.+)$/m, "- <u>$1</u>");
    assert.equal(
      validateAnnotatedReport(raw, highlighted, catalog, baseOptions()).validation.status,
      "PASS",
      measurement
    );
    for (const changed of [
      highlighted.replace("80", "160"),
      highlighted.replace("MHz", "GHz"),
    ]) {
      assert.equal(validateAnnotatedReport(raw, changed, catalog, baseOptions()).validation.status, "FAIL");
    }
  }
});

test("a ratio marker cannot acquire a newly appended shared unit", () => {
  assertPartialMarkerRejected(
    "채널 폭 40/80",
    "채널 폭 [[fact:V0001|40/80]] MHz",
    "80 MHz"
  );
});

test("punctuation cannot hide a new ratio assembled from separate quantity facts", () => {
  const raw = `${baseOptions().sectionHeader}\n- 5\n- 8\n`;
  const catalog = buildFactCatalog(raw);
  for (const prefix of ["result.", ".", "result:", "result!"]) {
    const annotated = `${baseOptions().sectionHeader}\n- ${prefix}[[fact:Q0001|5]]/[[fact:Q0002|8]]\n`;
    const validation = validateAnnotatedReport(raw, annotated, catalog, baseOptions()).validation;
    assert.ok(validation.issues.some(issue => issue.code === "unmarked_protected_fact" && issue.value === "5/8"), prefix);
    assert.strictEqual(hasNonOverridableV2Issue(validation), true);
  }
});

test("slash-separated named versions keep product binding and complete suffixes", () => {
  for (const product of ["GLIBC", "wpa_supplicant"]) {
    const range = "v2.12-rc.1+build.7/2.13b-rc2+build.8";
    const raw = `${baseOptions().sectionHeader}\n- ${product} ${range} 적용\n`;
    const catalog = buildFactCatalog(raw);
    const rangeFact = catalog.facts.find((fact) => fact.raw === range);
    assert.ok(rangeFact, `${product}: complete range fact`);
    assert.strictEqual(rangeFact.type, "named_version");
    assert.strictEqual(rangeFact.subject, product);

    const annotated = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    assert.strictEqual(
      validateAnnotatedReport(raw, annotated, catalog, baseOptions()).validation.status,
      "PASS"
    );
    for (const changed of [
      annotated.replace("rc.1", "rc.9"),
      annotated.replace("build.8", "build.9"),
    ]) {
      assert.strictEqual(
        validateAnnotatedReport(raw, changed, catalog, baseOptions()).validation.status,
        "FAIL"
      );
    }
    const changedProduct = annotated.replace(product, "other_product");
    assert.ok(validateAnnotatedReport(
      raw,
      changedProduct,
      catalog,
      baseOptions()
    ).validation.issues.some((issue) => issue.code === "fact_subject_mismatch"));
  }
});

test("schema v2 round trip uses one maximal span for connected facts", () => {
  const cases = [
    { title: "[Notion] boot+28s 개선", expectedFact: "+28s", mutation: "28s" },
    { title: "[Notion] gstApp+16s 단축", expectedFact: "+16s", mutation: "+16ms" },
    {
      title: "[Notion] lrd-9.0.0.x 배포",
      expectedFact: "lrd-9.0.0",
      mutation: "lrd-9.0.1",
    },
  ];

  for (const { title, expectedFact, mutation } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- ${title}\n`;
    const catalog = buildFactCatalog(raw);
    const annotated = annotateFactReferences(raw, catalog);
    const expanded = expandFactReferences(annotated, catalog);
    const result = validateAnnotatedReport(raw, expanded, catalog, baseOptions());

    assert.deepStrictEqual(catalog.facts.map((fact) => fact.raw), [expectedFact], title);
    assert.strictEqual(result.validation.status, "PASS", title);
    assert.strictEqual(result.cleanContent, raw, title);

    const changed = validateAnnotatedReport(
      raw,
      expanded.replace(`|${expectedFact}]]`, `|${mutation}]]`),
      catalog,
      baseOptions()
    ).validation;
    assert.strictEqual(changed.status, "FAIL", `${expectedFact} -> ${mutation}`);
    assert.ok(changed.issues.some((issue) => issue.code === "fact_value_mismatch"));
  }
});

test("schema v2 accepts exact facts and rejects both production mutations", () => {
  const catalog = buildFactCatalog(fixture.raw);
  const valid = validateAnnotatedReport(fixture.raw, fixture.valid, catalog, baseOptions());
  assert.strictEqual(valid.validation.status, "PASS");
  assert.strictEqual(valid.cleanContent.includes("[[fact:"), false);

  for (const content of [fixture.changedRatio, fixture.changedPassFail, fixture.changedCounter]) {
    const result = validateAnnotatedReport(fixture.raw, content, catalog, baseOptions());
    assert.strictEqual(result.validation.status, "FAIL");
    const issue = result.validation.issues.find((candidate) => candidate.code === "fact_value_mismatch");
    assert.ok(issue);
    assert.ok(issue.value);
    assert.ok(issue.factId);
    assert.deepStrictEqual(issue.expected, [catalog.facts.find((fact) => fact.id === issue.factId).raw]);
    assert.ok(issue.sourceLocation);
    assert.ok(issue.sourceExcerpt);
    assert.ok(issue.outputLocation);
    assert.ok(issue.outputExcerpt);
  }
});

test("schema v2 reports unmarked and independent section errors together", () => {
  const catalog = buildFactCatalog(fixture.raw);
  const content = `${fixture.valid}\n- invented 77건\n- 다른 줄 [[fact:Q9999|16건]]\n`;
  const { validation } = validateAnnotatedReport(fixture.raw, content, catalog, baseOptions());
  assert.deepStrictEqual(
    validation.issues.filter((issue) => issue.severity === "error").map((issue) => issue.code).sort(),
    ["unknown_fact_id", "unmarked_protected_fact"]
  );
});

test("schema v2 rejects a full fact marker used outside its source section", () => {
  const header = baseOptions().sectionHeader;
  const raw = `${header}\n- PIM\n  - iMX8MP BSP\n    - IIM-42652\n- Wireless Lan\n  - iMX93 BSP\n    - wlan-package\n`;
  const knownPaths = [["PIM", "iMX8MP BSP"], ["Wireless Lan", "iMX93 BSP"]];
  const catalog = buildFactCatalog(raw, [], { knownPaths });
  const wlanFact = catalog.facts.find((fact) => fact.raw === "iMX93");
  assert.ok(wlanFact);
  const output = `${header}\n- PIM\n  - iMX93 BSP [[fact:${wlanFact.id}|iMX93]]\n`;
  const result = validateAnnotatedReport(raw, output, catalog, {
    ...baseOptions(),
    knownPaths,
  });
  const issue = result.validation.issues.find((candidate) =>
    candidate.code === "fact_section_mismatch" && candidate.factId === wlanFact.id
  );
  assert.ok(issue);
  const expectedPath = ["Wireless Lan", "iMX93 BSP"];
  const actualPath = null;
  assert.deepStrictEqual(issue.expected, expectedPath);
  assert.deepStrictEqual(issue.actual, actualPath);
  assert.deepStrictEqual(issue.sourceLocation, wlanFact.sourceLocation);
  assert.strictEqual(issue.sourceExcerpt, "iMX93 BSP");
  assert.strictEqual(issue.outputLocation.line, 3);
  assert.strictEqual(issue.outputExcerpt, "- iMX93 BSP iMX93");
});

test("schema v2 reports value and section defects for a mutated full fact marker", () => {
  const header = baseOptions().sectionHeader;
  const raw = `${header}\n- PIM\n  - iMX8MP BSP\n    - IIM-42652\n- Wireless Lan\n  - iMX93 BSP\n    - wlan-package\n`;
  const knownPaths = [["PIM", "iMX8MP BSP"], ["Wireless Lan", "iMX93 BSP"]];
  const catalog = buildFactCatalog(raw, [], { knownPaths });
  const wlanFact = catalog.facts.find((fact) => fact.raw === "iMX93");
  assert.ok(wlanFact);
  const output = `${header}\n- PIM\n  - iMX93 BSP [[fact:${wlanFact.id}|iMX8MP]]\n`;
  const issues = validateAnnotatedReport(raw, output, catalog, {
    ...baseOptions(),
    knownPaths,
  }).validation.issues.filter((issue) => issue.factId === wlanFact.id);

  assert.ok(issues.some((issue) => issue.code === "fact_value_mismatch"));
  assert.ok(issues.some((issue) => issue.code === "fact_section_mismatch"));
});

test("schema v2 accepts only closed normalization and binds counted subjects", () => {
  const raw = `${fixture.raw}- 센서 16건 점검\n`;
  const catalog = buildFactCatalog(raw);
  const spaced = fixture.valid.replace("5/8 PASS", "5 / 8 PASS");
  assert.strictEqual(validateAnnotatedReport(raw, spaced, catalog, baseOptions()).validation.status, "PASS");

  const wrongSubject = `${fixture.valid}\n- 센서 [[fact:Q0001|16건]] 점검\n`;
  const wrong = validateAnnotatedReport(raw, wrongSubject, catalog, baseOptions()).validation;
  assert.ok(wrong.issues.some((issue) => issue.code === "fact_subject_mismatch"));
});

test("schema v2 strips only known commit and changelog prefixes from counted subjects", () => {
  for (const sourceLine of [
    "feat(scripts): PR 자동리뷰 3종 집계 게이트 추가",
    "CHANGELOG Unreleased · PR 자동리뷰 3종 집계 게이트 추가",
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- ${sourceLine}\n`;
    const catalog = buildFactCatalog(raw);
    const fact = catalog.facts.find((candidate) => candidate.target === "종");
    const content = [
      baseOptions().sectionHeader,
      `- PR 자동리뷰 [[fact:${fact.id}|${fact.raw}]]종 집계 게이트 추가`,
      "",
    ].join("\n");

    assert.strictEqual(
      validateAnnotatedReport(raw, content, catalog, baseOptions()).validation.status,
      "PASS",
      sourceLine
    );
  }
});

test("schema v2 binds PR and issue hash numbers as references across summary rewrites", () => {
  const raw = [
    baseOptions().sectionHeader,
    "- [Notion] gstApp sync validation (이슈 #51, PR #53·#54 머지)",
    "- [Notion] peer route fix (PR #184·#185·#186, 온타겟 검증)",
    "",
  ].join("\n");
  const catalog = buildFactCatalog(raw);
  const fact = (surface, subject) => catalog.facts.find((candidate) =>
    candidate.raw === surface && candidate.subject === subject
  );

  const issue51 = fact("51", "issue");
  const pr53 = fact("53", "pull_request");
  const pr54 = fact("54", "pull_request");
  const pr184 = fact("184", "pull_request");
  const pr185 = fact("185", "pull_request");
  const pr186 = fact("186", "pull_request");
  for (const reference of [issue51, pr53, pr54, pr184, pr185, pr186]) {
    assert.ok(reference);
    assert.strictEqual(reference.type, "reference_number");
  }

  const rewritten = [
    baseOptions().sectionHeader,
    `- PR #[[fact:${pr53.id}|53]]·#[[fact:${pr54.id}|54]] 머지, 관련 이슈 #[[fact:${issue51.id}|51]] 종료`,
    `- 안정성 확보 (PR #[[fact:${pr184.id}|184]]·#[[fact:${pr185.id}|185]]·#[[fact:${pr186.id}|186]] 온타겟 검증)`,
    "",
  ].join("\n");
  assert.strictEqual(
    validateAnnotatedReport(raw, rewritten, catalog, baseOptions()).validation.status,
    "PASS"
  );

  const rebound = rewritten.replace(
    `관련 이슈 #[[fact:${issue51.id}|51]]`,
    `관련 PR #[[fact:${issue51.id}|51]]`
  );
  const validation = validateAnnotatedReport(raw, rebound, catalog, baseOptions()).validation;
  assert.strictEqual(validation.status, "FAIL");
  assert.ok(validation.issues.some((issue) =>
    issue.code === "fact_subject_mismatch"
    && issue.factId === issue51.id
    && issue.actual === "pull_request"
  ));
});

test("schema v2 rejects arithmetic, conversion, and rounding outside markers", () => {
  const catalog = buildFactCatalog(fixture.raw);
  const content = `${fixture.valid}\n- 파생 집계 13건, 비율 62.5%, 평균 2.7건\n`;
  const validation = validateAnnotatedReport(fixture.raw, content, catalog, baseOptions()).validation;
  assert.ok(validation.issues.filter((issue) => issue.code === "unmarked_protected_fact").length >= 3);
});

test("schema v2 requires an explicit system-fact marker for an ISO date", () => {
  const catalog = buildFactCatalog(fixture.raw, [
    { type: "meeting_date", raw: "2026-08-26", subject: "meeting date" },
  ]);
  const content = `${fixture.valid}\n- 회의일 2026-08-26\n`;
  const validation = validateAnnotatedReport(fixture.raw, content, catalog, baseOptions()).validation;
  assert.ok(validation.issues.some((issue) => issue.code === "unmarked_protected_fact"));
});

test("schema v2 rejects a changed bare number through the catalog and output scanner", () => {
  const raw = `${baseOptions().sectionHeader}\n- queue depth 4096\n`;
  const catalog = buildFactCatalog(raw);

  assert.deepStrictEqual(catalog.facts.map(({ id, raw: surface }) => [id, surface]), [
    ["Q0001", "4096"],
  ]);
  const validation = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- queue depth 8192\n`,
    catalog,
    baseOptions()
  ).validation;

  assert.strictEqual(validation.status, "FAIL");
  assert.ok(validation.issues.some(
    (issue) => issue.code === "unmarked_protected_fact" && issue.value === "8192"
  ));
});

test("schema v2 rejects a changed single-component v-prefixed version", () => {
  const raw = `${baseOptions().sectionHeader}\n- API v2 적용\n`;
  const catalog = buildFactCatalog(raw);
  const validation = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- API v3 적용\n`,
    catalog,
    baseOptions()
  ).validation;

  assert.deepStrictEqual(catalog.facts.map(({ id, raw: surface }) => [id, surface]), [
    ["V0001", "v2"],
  ]);
  assert.strictEqual(validation.status, "FAIL");
  assert.ok(validation.issues.some(
    (issue) => issue.code === "unmarked_protected_fact" && issue.value === "v3"
  ));
});

test("schema v2 rejects changes to quantities with attached ASCII units", () => {
  const cases = [
    { source: "30fps", mutation: "60fps" },
    { source: "4K", mutation: "8K" },
    { source: "10bit", mutation: "12bit" },
    { source: "4096bps", mutation: "8192bps" },
  ];

  for (const { source, mutation } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- 측정값 ${source}\n`;
    const catalog = buildFactCatalog(raw);
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 측정값 ${mutation}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.deepStrictEqual(catalog.facts.map((fact) => fact.raw), [source], source);
    assert.strictEqual(validation.status, "FAIL", mutation);
    assert.ok(validation.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === mutation
    ), mutation);
  }
});

test("schema v2 protects compound, symbolic, and hyphenated quantities", () => {
  const cases = [
    { source: "4K60fps", mutation: "8K120fps" },
    { source: "1080p30fps", mutation: "2160p60fps" },
    { source: "85°C", mutation: "85°F" },
    { source: "32-bit", mutation: "32-byte" },
  ];

  for (const { source, mutation } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- 측정값 ${source}\n`;
    const catalog = buildFactCatalog(raw);
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 측정값 ${mutation}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.deepStrictEqual(catalog.facts.map((fact) => fact.raw), [source], source);
    assert.strictEqual(validation.status, "FAIL", mutation);
    assert.ok(validation.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === mutation
    ), mutation);
  }
});

test("schema v2 protects numeric protocol and algorithm identifiers", () => {
  const cases = [
    { source: "IPv6", mutation: "IPv4" },
    { source: "H264", mutation: "H265" },
    { source: "SHA256", mutation: "SHA512" },
    { source: "IPv6지원", mutation: "IPv4지원", protected: "IPv6", changed: "IPv4" },
    { source: "H264코덱", mutation: "H265코덱", protected: "H264", changed: "H265" },
    { source: "SHA256해시", mutation: "SHA512해시", protected: "SHA256", changed: "SHA512" },
  ];

  for (const { source, mutation, protected: protectedSurface = source, changed = mutation } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- 식별자 ${source}\n`;
    const catalog = buildFactCatalog(raw);
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 식별자 ${mutation}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.deepStrictEqual(catalog.facts.map((fact) => fact.raw), [protectedSurface], source);
    assert.strictEqual(validation.status, "FAIL", mutation);
    assert.ok(validation.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === changed
    ), mutation);
  }
});

test("schema v2 protects space-separated engineering units without absorbing nouns", () => {
  const cases = [
    { source: "12 V", mutation: "12 A" },
    { source: "250 mA", mutation: "250 V" },
    { source: "60 fps", mutation: "60 bps" },
    { source: "85 °C", mutation: "85 °F" },
    { source: "10µs", mutation: "10Ω" },
    { source: "10MB/s", mutation: "10MB/h" },
    { source: "85\u00a0°C", mutation: "85\u00a0°F" },
    { source: "10 m/s²", mutation: "10 m/s³" },
    { source: "10 N·m", mutation: "10 N·s" },
    { source: "5000 mAh", mutation: "5000 Ah" },
    { source: "12 px", mutation: "12 pt" },
    { source: "47 µF", mutation: "47 nF" },
    { source: "3 mol", mutation: "3 cd" },
    { source: "1000 hPa", mutation: "1000 kPa" },
    { source: "10 fF", mutation: "10 pF" },
    { source: "10 daN", mutation: "10 kN" },
    { source: "2 aT", mutation: "2 fT" },
    { source: "30 psi", mutation: "30 psig" },
    { source: "5 bar", mutation: "5 psi" },
    { source: "760 Torr", mutation: "760 mmHg" },
    { source: "29.92 inHg", mutation: "29.92 atm" },
  ];

  for (const { source, mutation } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- 측정값 ${source}\n`;
    const catalog = buildFactCatalog(raw);
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 측정값 ${mutation}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.deepStrictEqual(catalog.facts.map((fact) => fact.raw), [source], source);
    assert.strictEqual(validation.status, "FAIL", mutation);
    assert.ok(validation.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === mutation
    ), mutation);
  }

  const nounRaw = `${baseOptions().sectionHeader}\n- processed 1e6 tests\n`;
  assert.deepStrictEqual(
    buildFactCatalog(nounRaw).facts.map((fact) => fact.raw),
    ["1e6"]
  );
  const unicodeNounRaw = `${baseOptions().sectionHeader}\n- measured 12 mètres\n`;
  assert.deepStrictEqual(
    buildFactCatalog(unicodeNounRaw).facts.map((fact) => fact.raw),
    ["12"]
  );
  const attachedUnicodeNounRaw = `${baseOptions().sectionHeader}\n- measured 12mètres\n`;
  assert.deepStrictEqual(
    buildFactCatalog(attachedUnicodeNounRaw).facts.map((fact) => fact.raw),
    []
  );
  const lineSeparatorRaw = `${baseOptions().sectionHeader}\n- measured 12\u2028V\n`;
  assert.deepStrictEqual(
    buildFactCatalog(lineSeparatorRaw).facts.map((fact) => fact.raw),
    ["12"]
  );
  for (const ordinaryText of [
    "process 2 at a time",
    "compare 4 as shown",
    "wake 3 am tomorrow",
  ]) {
    assert.deepStrictEqual(
      buildFactCatalog(ordinaryText).facts.map((fact) => fact.raw),
      [ordinaryText.match(/\d+/)[0]],
      ordinaryText
    );
  }

  const pressureRaw = `${baseOptions().sectionHeader}\n- 압력 1000 hPa\n`;
  const pressureCatalog = buildFactCatalog(pressureRaw);
  const pressureBypass = validateAnnotatedReport(
    pressureRaw,
    `${baseOptions().sectionHeader}\n- 압력 [[fact:Q0001|1000]] bar\n`,
    pressureCatalog,
    baseOptions()
  ).validation;
  assert.strictEqual(pressureBypass.status, "FAIL");
  assert.ok(pressureBypass.issues.some((issue) => issue.code === "fact_value_mismatch"));

  for (const { source, markerValue, mutation } of [
    { source: "60 FPS", markerValue: "60", mutation: "BPS" },
    { source: "100 Mhz", markerValue: "100", mutation: "Ghz" },
    { source: "20 OHM", markerValue: "20", mutation: "LUX" },
    { source: "30 psi", markerValue: "30", mutation: "psig" },
    { source: "5 bar", markerValue: "5", mutation: "psi" },
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- 측정값 ${source}\n`;
    const catalog = buildFactCatalog(raw);
    const bypass = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 측정값 [[fact:Q0001|${markerValue}]] ${mutation}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.deepStrictEqual(catalog.facts.map((fact) => fact.raw), [source], source);
    assert.strictEqual(bypass.status, "FAIL", `${source} -> ${mutation}`);
    assert.ok(bypass.issues.some((issue) => issue.code === "fact_value_mismatch"));
  }
});

test("schema v2 rejects changes to scientific-notation quantities", () => {
  const cases = [
    { source: "1e6", mutation: "1e9" },
    { source: "1e6 ns", mutation: "1e9 ns" },
  ];

  for (const { source, mutation } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- 측정값 ${source}\n`;
    const catalog = buildFactCatalog(raw);
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 측정값 ${mutation}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.deepStrictEqual(catalog.facts.map((fact) => fact.raw), [source], source);
    assert.strictEqual(validation.status, "FAIL", mutation);
    assert.ok(validation.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === mutation
    ), mutation);
  }
});

test("schema v2 scientific notation does not absorb a following English noun", () => {
  const raw = `${baseOptions().sectionHeader}\n- processed 1e6 tests\n`;
  const catalog = buildFactCatalog(raw);

  assert.deepStrictEqual(catalog.facts.map(({ raw: surface, subject }) => ({
    surface,
    subject,
  })), [{ surface: "1e6", subject: "processed" }]);
});

test("schema v2 binds space-separated English quantity targets", () => {
  const cases = [
    { source: "Retention: 30 days", target: "days", mutation: "weeks" },
    { source: "CPU: 4 cores", target: "cores", mutation: "threads" },
    { source: "processed 1e6 tests", target: "tests", mutation: "cases" },
    { source: "retry after 1 day", target: "day", mutation: "week" },
    { source: "team has 2 people", target: "people", mutation: "users" },
    { source: "Retention: 30 business days", target: "days", mutation: "business weeks" },
    { source: "CPU: 4 logical cores", target: "cores", mutation: "logical threads" },
    { source: "handled 30 user-facing requests", target: "requests", mutation: "user-facing tasks" },
    { source: "generated 5 high priority customer support tickets", target: "tickets", mutation: "high priority customer support requests" },
    { source: "build 2 images", target: "images", mutation: "containers" },
    { source: "count 2 errors", target: "errors", mutation: "warnings" },
    { source: "list 2 repositories", target: "repositories", mutation: "servers" },
    { source: "copy 2 files", target: "files", mutation: "folders" },
    { source: "configured 1 image processing pipeline", target: "pipeline", mutation: "workflow" },
    { source: "track 2 aircraft", target: "aircraft", mutation: "drones" },
    { source: "deploy 2 fish", target: "fish", mutation: "workers" },
    { source: "publish 1 report next week", target: "report", mutation: "summary" },
    { source: "generated 5 reports for users", target: "reports", mutation: "summaries" },
    { source: "processed 2 files with errors", target: "files", mutation: "folders" },
    { source: "generated 5 reports about bugs", target: "reports", mutation: "summaries" },
    { source: "processed 2 files after tests", target: "files", mutation: "folders" },
    { source: "generated 5 user reports", target: "reports", mutation: "summaries" },
    { source: "processed 2 test files", target: "files", mutation: "folders" },
    { source: "created 3 project reports", target: "reports", mutation: "summaries" },
    { source: "generated at least 5 reports", target: "reports", mutation: "summaries" },
    { source: "generated no more than 5 reports", target: "reports", mutation: "summaries" },
    { source: "created 3 alias mapping reports", target: "reports", mutation: "summaries" },
    { source: "configured 1 alias mapping pipeline", target: "pipeline", mutation: "workflow" },
    { source: "generated 2 image processing pipeline reports", target: "reports", mutation: "summaries" },
  ];

  for (const { source, target, mutation } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- ${source}\n`;
    const catalog = buildFactCatalog(raw);
    const fact = catalog.facts[0];
    const exact = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- ${source.replace(fact.raw, `[[fact:${fact.id}|${fact.raw}]]`)}\n`,
      catalog,
      baseOptions()
    ).validation;
    const changed = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- ${source.replace(fact.raw, `[[fact:${fact.id}|${fact.raw}]]`).replace(target, mutation)}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.strictEqual(fact.target, target, source);
    assert.strictEqual(exact.status, "PASS", source);
    assert.strictEqual(changed.status, "FAIL", `${source} -> ${mutation}`);
    assert.ok(changed.issues.some((issue) => issue.code === "fact_subject_mismatch"));
  }

  for (const source of [
    "process 2 at a time",
    "compare 4 as shown",
    "wake 3 am tomorrow",
    "version 2 is stable",
    "phase 2 will start",
    "phase 1 will start",
    "phase 2 starts tomorrow",
    "phase 1 starts",
    "version 2 works correctly",
    "worker 2 starts tomorrow",
    "camera 2 boots normally",
    "camera module 2 boots normally",
    "server node 2 handles requests",
    "worker 2 reports today",
    "release build 2 boots normally",
    "release build 2 reports today",
    "certificate 2 expires soon",
    "generated report; worker 2 reports today",
    "generated report. worker 2 reports today",
    "generated report | worker 2 reports today",
    "generated report: worker 2 reports today",
    "HTTP 2 support remains",
    "step 3 failed yesterday",
    "step 1 failed yesterday",
  ]) {
    assert.strictEqual(buildFactCatalog(source).facts[0].target, undefined, source);
  }

  for (const { source, output } of [
    { source: "worker 2 starts tomorrow", output: "worker [[fact:Q0001|2]] begins tomorrow" },
    { source: "version 2 works correctly", output: "version [[fact:Q0001|2]] functions correctly" },
    { source: "1 test passes today", output: "[[fact:Q0001|1]] test succeeds today" },
    { source: "1 day left", output: "[[fact:Q0001|1]] day remaining" },
    { source: "generated 1 report today", output: "generated [[fact:Q0001|1]] report yesterday" },
    { source: "2 tests run today", output: "[[fact:Q0001|2]] tests execute today" },
    { source: "camera 2 boots normally", output: "camera [[fact:Q0001|2]] initializes normally" },
    { source: "camera module 2 boots normally", output: "camera module [[fact:Q0001|2]] initializes normally" },
    { source: "server node 2 handles requests", output: "server node [[fact:Q0001|2]] processes requests" },
    { source: "worker 2 reports today", output: "worker [[fact:Q0001|2]] reports tomorrow" },
    { source: "release build 2 boots normally", output: "release build [[fact:Q0001|2]] initializes normally" },
    { source: "release build 2 reports today", output: "release build [[fact:Q0001|2]] summarizes today" },
    { source: "certificate 2 expires soon", output: "certificate [[fact:Q0001|2]] renews soon" },
    { source: "generated report; worker 2 reports today", output: "generated report; worker [[fact:Q0001|2]] summarizes today" },
    { source: "generated report. worker 2 reports today", output: "generated report. worker [[fact:Q0001|2]] summarizes today" },
    { source: "generated report | worker 2 reports today", output: "generated report | worker [[fact:Q0001|2]] summarizes today" },
    { source: "generated report: worker 2 reports today", output: "generated report: worker [[fact:Q0001|2]] summarizes today" },
    { source: "publish 1 report next week", output: "publish [[fact:Q0001|1]] report following week" },
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- ${source}\n`;
    assert.strictEqual(
      validateAnnotatedReport(
        raw,
        `${baseOptions().sectionHeader}\n- ${output}\n`,
        buildFactCatalog(raw),
        baseOptions()
      ).validation.status,
      "PASS",
      `${source} -> ${output}`
    );
  }
});

test("schema v2 rejects attached-unit and exponent suffixes outside number markers", () => {
  const cases = [
    { rawLine: "rate 30", annotatedLine: "rate [[fact:Q0001|30]]fps", value: "30fps" },
    { rawLine: "scale 1", annotatedLine: "scale [[fact:Q0001|1]]e9 ns", value: "1e9 ns" },
  ];

  for (const { rawLine, annotatedLine, value } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- ${rawLine}\n`;
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- ${annotatedLine}\n`,
      buildFactCatalog(raw),
      baseOptions()
    ).validation;

    assert.strictEqual(validation.status, "FAIL", annotatedLine);
    assert.ok(validation.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === value
    ), annotatedLine);
  }
});

test("schema v2 rejects altered fact-reference prefixes", () => {
  const raw = `${baseOptions().sectionHeader}\n- 결과 5/8 PASS\n`;
  const catalog = buildFactCatalog(raw);

  for (const marker of ["[[FACT:T0001]]", "[[fact :T0001]]"]) {
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 결과 ${marker}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.strictEqual(validation.status, "FAIL", marker);
    assert.ok(validation.issues.some((issue) => issue.code === "malformed_fact_marker"), marker);
  }
});

test("schema v2 rejects split and Unicode-altered fact-reference prefixes", () => {
  const raw = `${baseOptions().sectionHeader}\n- 결과 5/8 PASS\n`;
  const catalog = buildFactCatalog(raw);
  const markers = [
    "[ [fact:T0001]]",
    "[\t[fact:T0001]]",
    "[[\nfact:T0001]]",
    "[[fact\u00a0:T0001]]",
    "[[fact\u200b:T0001]]",
    "[[fa\u200bct:S0001]]",
    "[[f\u200ba\u200bc\u200bt:S0001]]",
    "[[fa\u200cct:S0001]]",
    "[[fa\u200dct:S0001]]",
    "[[fa\u2060ct:S0001]]",
    "[[fa\ufe0fct:S0001]]",
    "[[fa\u034fct:S0001]]",
    "[[fa\u{e0001}ct:S0001]]",
    "[[fact：T0001]]",
    "［［fact：S0001］］",
    "[[ｆａｃｔ：S0001]]",
  ];

  for (const marker of markers) {
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 결과 ${marker}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.strictEqual(validation.status, "FAIL", JSON.stringify(marker));
    assert.ok(validation.issues.some(
      (issue) => issue.code === "malformed_fact_marker"
    ), JSON.stringify(marker));
  }
});

test("schema v2 rejects Markdown-escaped fact-reference prefixes", () => {
  const raw = `${baseOptions().sectionHeader}\n- 결과 5/8 PASS\n`;
  const catalog = buildFactCatalog(raw);
  const markers = [
    "[\\[fact:T0001]]",
    "\\[\\[fact:T0001]]",
    "[[fact\\:T0001]]",
  ];

  for (const marker of markers) {
    const validation = validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- 결과 ${marker}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.strictEqual(validation.status, "FAIL", JSON.stringify(marker));
    assert.ok(validation.issues.some(
      (issue) => issue.code === "malformed_fact_marker"
    ), JSON.stringify(marker));
  }
});

test("schema v2 rejects impossible passed-over-total claims", () => {
  const invalidRaw = `${baseOptions().sectionHeader}\n- 결과 34/0 PASS\n`;
  const invalid = validateAnnotatedReport(
    invalidRaw,
    `${baseOptions().sectionHeader}\n- 결과 [[fact:T0001|34/0 PASS]]\n`,
    buildFactCatalog(invalidRaw),
    baseOptions()
  ).validation;

  assert.strictEqual(invalid.status, "FAIL");
  assert.ok(invalid.issues.some((issue) => issue.code === "invalid_test_ratio"));
  assert.strictEqual(hasNonOverridableV2Issue(invalid), true);

  const validRaw = `${baseOptions().sectionHeader}\n- 결과 PASS 34/0\n`;
  const valid = validateAnnotatedReport(
    validRaw,
    `${baseOptions().sectionHeader}\n- 결과 [[fact:T0001|PASS 34/0]]\n`,
    buildFactCatalog(validRaw),
    baseOptions()
  ).validation;
  assert.strictEqual(valid.status, "PASS");
});

test("schema v2 rejects test counts that exceed safe integer precision", () => {
  const raw = `${baseOptions().sectionHeader}\n- 결과 999999999999999999999999999999/999999999999999999999999999998 PASS\n`;
  const validation = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- 결과 [[fact:T0001|999999999999999999999999999999/999999999999999999999999999998 PASS]]\n`,
    buildFactCatalog(raw),
    baseOptions()
  ).validation;

  assert.strictEqual(validation.status, "FAIL");
  assert.ok(validation.issues.some((issue) => issue.code === "unsafe_test_count"));
  assert.strictEqual(hasNonOverridableV2Issue(validation), true);
});

test("schema v2 rejects facts synthesized from separate source lines", () => {
  const dimensionRaw = `${baseOptions().sectionHeader}\n- queue depth 4096\nx 1080\n`;
  const dimension = validateAnnotatedReport(
    dimensionRaw,
    `${baseOptions().sectionHeader}\n- queue depth: [[fact:Q0001|4096x1080]]\n`,
    buildFactCatalog(dimensionRaw),
    baseOptions()
  ).validation;
  assert.strictEqual(dimension.status, "FAIL");
  assert.ok(dimension.issues.some((issue) => issue.code === "fact_value_mismatch"));

  const countedRaw = `${baseOptions().sectionHeader}\n- 작업 3건\n방안 검토\n`;
  const counted = validateAnnotatedReport(
    countedRaw,
    `${baseOptions().sectionHeader}\n- [[fact:Q0001|3건]] 방안 검토\n`,
    buildFactCatalog(countedRaw),
    baseOptions()
  ).validation;
  assert.strictEqual(counted.status, "FAIL");
  assert.ok(counted.issues.some((issue) =>
    issue.code === "fact_subject_mismatch"
    && issue.expected.includes("작업")
    && issue.actual === "방안"
  ));
});

test("schema v2 closed normalizations preserve same-line tab spacing", () => {
  const raw = `${baseOptions().sectionHeader}\n- ratio 5\t/ 8\n- frame 1920\t× 1080\n`;
  const validation = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ratio [[fact:V0001|5/8]]\n- frame [[fact:Q0001|1920x1080]]\n`,
    buildFactCatalog(raw),
    baseOptions()
  ).validation;

  assert.strictEqual(validation.status, "PASS");
});

test("schema v2 binds a bare number to its immediately following Korean counted target", () => {
  const raw = `${baseOptions().sectionHeader}\n- 3 방안 적용\n`;
  const catalog = buildFactCatalog(raw);
  const exact = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- [[fact:Q0001|3]] 방안 적용\n`,
    catalog,
    baseOptions()
  ).validation;
  const rebound = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- [[fact:Q0001|3]] 캠페인 적용\n`,
    catalog,
    baseOptions()
  ).validation;

  assert.strictEqual(exact.status, "PASS");
  assert.strictEqual(rebound.status, "FAIL");
  assert.ok(rebound.issues.some((issue) =>
    issue.code === "fact_subject_mismatch"
    && issue.expected.includes("방안")
    && issue.actual === "캠페인"
  ));
});

test("schema v2 ignores Notion and underline decoration when binding quantity subjects", () => {
  const raw = `${baseOptions().sectionHeader}\n- [Notion] gstApp 4채널 녹화 싱크 검증\n`;
  const catalog = buildFactCatalog(raw);
  const validateLine = (line) => validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ${line}\n`,
    catalog,
    baseOptions()
  ).validation;

  assert.strictEqual(
    validateLine("<u>gstApp [[fact:Q0001|4]]채널 녹화 싱크 검증</u>").status,
    "PASS"
  );
  const rebound = validateLine("<u>WLAN [[fact:Q0001|4]]채널 녹화 싱크 검증</u>");
  assert.strictEqual(rebound.status, "FAIL");
  assert.ok(rebound.issues.some((issue) =>
    issue.code === "fact_subject_mismatch"
    && issue.expected.some((subject) => subject.includes("gstApp"))
    && issue.actual === "WLAN"
  ));
});

test("schema v2 binds an attached Korean target to its quantity marker", () => {
  const raw = `${baseOptions().sectionHeader}\n- gstApp 2채널 녹화 검증\n`;
  const catalog = buildFactCatalog(raw);
  const validateLine = (line) => validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ${line}\n`,
    catalog,
    baseOptions()
  ).validation;

  assert.strictEqual(
    validateLine("gstApp [[fact:Q0001|2]]채널 녹화 검증").status,
    "PASS"
  );
  const rebound = validateLine("gstApp [[fact:Q0001|2]]포트 녹화 검증");
  assert.strictEqual(rebound.status, "FAIL");
  assert.ok(rebound.issues.some((issue) =>
    issue.code === "fact_subject_mismatch"
    && issue.expected.includes("채널")
    && issue.actual === "포트"
  ));
});

test("schema v2 compares fact subjects and targets after Redmine astral normalization", () => {
  const raw = `${baseOptions().sectionHeader}\n- gst😀App 2채😀널 녹화 검증\n`;
  const catalog = buildFactCatalog(raw);
  const result = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- gstApp [[fact:Q0001|2]]채널 녹화 검증\n`,
    catalog,
    baseOptions()
  ).validation;

  assert.strictEqual(result.status, "PASS");
  assert.strictEqual(catalog.facts[0].subject, "gstApp");
  assert.strictEqual(catalog.facts[0].target, "채널");
});

test("schema v2 binds every deterministic Q subject across label and following-target shapes", () => {
  const cases = [
    {
      rawLine: "3 방안 적용",
      exactLine: "방안 수: [[fact:Q0001|3]].",
      reboundLine: "캠페인 수: [[fact:Q0001|3]].",
      expected: "방안",
      actual: "캠페인",
    },
    {
      rawLine: "queue depth 4096",
      exactLine: "queue depth: [[fact:Q0001|4096]]",
      reboundLine: "[[fact:Q0001|4096]] 캠페인 적용",
      expected: "queue depth",
      actual: "캠페인",
    },
  ];

  for (const fixture of cases) {
    const raw = `${baseOptions().sectionHeader}\n- ${fixture.rawLine}\n`;
    const catalog = buildFactCatalog(raw);
    const validateLine = (line) => validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- ${line}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.strictEqual(validateLine(fixture.exactLine).status, "PASS");
    const rebound = validateLine(fixture.reboundLine);
    assert.strictEqual(rebound.status, "FAIL");
    assert.ok(rebound.issues.some((issue) =>
      issue.code === "fact_subject_mismatch"
      && issue.expected.includes(fixture.expected)
      && issue.actual === fixture.actual
    ));
  }

  const labelledRaw = `${baseOptions().sectionHeader}\n- queue depth 4096\n`;
  const missing = validateAnnotatedReport(
    labelledRaw,
    `${baseOptions().sectionHeader}\n- [[fact:Q0001|4096]]\n`,
    buildFactCatalog(labelledRaw),
    baseOptions()
  ).validation;
  assert.strictEqual(missing.status, "FAIL");
  assert.ok(missing.issues.some(
    (issue) => issue.code === "fact_subject_mismatch" && issue.actual === null
  ));

  const subjectlessRaw = `${baseOptions().sectionHeader}\n- 4096\n`;
  const subjectless = validateAnnotatedReport(
    subjectlessRaw,
    `${baseOptions().sectionHeader}\n- [[fact:Q0001|4096]]\n`,
    buildFactCatalog(subjectlessRaw),
    baseOptions()
  ).validation;
  assert.strictEqual(subjectless.status, "PASS");
});

test("schema v2 preserves lexical Korean subjects in label and following-target shapes", () => {
  const cases = [
    {
      rawLine: "신뢰도 3",
      exactLine: "신뢰도: [[fact:Q0001|3]]",
      collapsedLine: "신뢰: [[fact:Q0001|3]]",
    },
    {
      rawLine: "3 신뢰도 확인",
      exactLine: "[[fact:Q0001|3]] 신뢰도 확인",
      collapsedLine: "[[fact:Q0001|3]] 신뢰 확인",
    },
  ];

  for (const { rawLine, exactLine, collapsedLine } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- ${rawLine}\n`;
    const catalog = buildFactCatalog(raw);
    const validateLine = (line) => validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- ${line}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.strictEqual(validateLine(exactLine).status, "PASS");
    const collapsed = validateLine(collapsedLine);
    assert.strictEqual(collapsed.status, "FAIL");
    assert.ok(collapsed.issues.some((issue) =>
      issue.code === "fact_subject_mismatch"
      && issue.expected.includes("신뢰도")
      && issue.actual === "신뢰"
    ));
  }
});

test("schema v2 normalizes only closed Korean subject particles around the same noun", () => {
  const raw = [
    baseOptions().sectionHeader,
    "- [Notion] iw DUMP 계열은 드라이버 에러를 exit 0으로 삼킨다",
    "",
  ].join("\n");
  const catalog = buildFactCatalog(raw);
  const zero = catalog.facts.find((candidate) => candidate.raw === "0");
  assert.ok(zero);

  const validateLine = (line) => validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ${line}\n`,
    catalog,
    baseOptions()
  ).validation;
  assert.strictEqual(
    validateLine(`iw DUMP 계열이 드라이버 에러를 exit [[fact:${zero.id}|0]]으로 삼킨다`).status,
    "PASS"
  );

  const changedNoun = validateLine(
    `iw DUMP 채널이 드라이버 에러를 exit [[fact:${zero.id}|0]]으로 삼킨다`
  );
  assert.strictEqual(changedNoun.status, "FAIL");
  assert.ok(changedNoun.issues.some((issue) => issue.code === "fact_subject_mismatch"));
});

test("schema v2 accepts particle changes on one-syllable nouns without collapsing lexical endings", () => {
  const oneSyllableRaw = `${baseOptions().sectionHeader}\n- 값은 exit 0으로 유지\n`;
  const oneSyllableCatalog = buildFactCatalog(oneSyllableRaw);
  const zero = oneSyllableCatalog.facts.find((candidate) => candidate.raw === "0");
  assert.ok(zero);
  assert.strictEqual(
    validateAnnotatedReport(
      oneSyllableRaw,
      `${baseOptions().sectionHeader}\n- 값이 exit [[fact:${zero.id}|0]]으로 유지\n`,
      oneSyllableCatalog,
      baseOptions()
    ).validation.status,
    "PASS"
  );

  const lexicalRaw = `${baseOptions().sectionHeader}\n- 전문가 exit 0으로 검증\n`;
  const lexicalCatalog = buildFactCatalog(lexicalRaw);
  const lexicalZero = lexicalCatalog.facts.find((candidate) => candidate.raw === "0");
  assert.ok(lexicalZero);
  const collapsed = validateAnnotatedReport(
    lexicalRaw,
    `${baseOptions().sectionHeader}\n- 전문 exit [[fact:${lexicalZero.id}|0]]으로 검증\n`,
    lexicalCatalog,
    baseOptions()
  ).validation;
  assert.strictEqual(collapsed.status, "FAIL");
  assert.ok(collapsed.issues.some((issue) => issue.code === "fact_subject_mismatch"));
});

test("schema v2 accepts closed particles attached to unchanged technical nouns", () => {
  const raw = [
    baseOptions().sectionHeader,
    "- PR은 exit 0으로 유지",
    "- gstApp은 exit 1으로 유지",
    "",
  ].join("\n");
  const catalog = buildFactCatalog(raw);
  const zero = catalog.facts.find((candidate) => candidate.raw === "0");
  const one = catalog.facts.find((candidate) => candidate.raw === "1");
  assert.ok(zero);
  assert.ok(one);

  const rewritten = [
    baseOptions().sectionHeader,
    `- PR이 exit [[fact:${zero.id}|0]]으로 유지`,
    `- gstApp이 exit [[fact:${one.id}|1]]으로 유지`,
    "",
  ].join("\n");
  assert.strictEqual(
    validateAnnotatedReport(raw, rewritten, catalog, baseOptions()).validation.status,
    "PASS"
  );

  const changedToken = rewritten.replace("PR이 exit", "MR이 exit");
  const validation = validateAnnotatedReport(raw, changedToken, catalog, baseOptions()).validation;
  assert.strictEqual(validation.status, "FAIL");
  assert.ok(validation.issues.some((issue) => issue.code === "fact_subject_mismatch"));
});

function assertPartialMarkerRejected(rawLine, annotatedLine, expectedValue) {
  const raw = `${baseOptions().sectionHeader}\n- ${rawLine}\n`;
  const validation = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ${annotatedLine}\n`,
    buildFactCatalog(raw),
    baseOptions()
  ).validation;

  assert.strictEqual(validation.status, "FAIL");
  assert.ok(validation.issues.some(
    (issue) => issue.code === "unmarked_protected_fact" && issue.value === expectedValue
  ));
}

test("schema v2 rejects a test result that only intersects a counted marker", () => {
  assertPartialMarkerRejected(
    "16건 저장소 배포",
    "[[fact:Q0001|16건]] PASS, 실패 1건 저장소 배포",
    "16건 PASS, 실패 1건"
  );
});

test("schema v2 rejects a PASS suffix outside a ratio marker", () => {
  assertPartialMarkerRejected("ratio 5/8", "ratio [[fact:V0001|5/8]] PASS", "5/8 PASS");
});

test("schema v2 rejects a percentage suffix outside a decimal marker", () => {
  assertPartialMarkerRejected("success 62.5", "success [[fact:V0001|62.5]]%", "62.5%");
});

test("schema v2 rejects a unit suffix outside a bare-number marker", () => {
  assertPartialMarkerRejected("timeout 4", "timeout [[fact:Q0001|4]] ms", "4 ms");
});

test("schema v2 rejects every protected suffix that extends beyond an exact marker", () => {
  const cases = [
    {
      rawLine: "ratio -5\t/ +8",
      exactLine: "ratio [[fact:V0001|-5\t/ +8]]",
      partialLine: "ratio [[fact:V0001|-5\t/ +8]]\tms",
      expectedValue: "+8\tms",
    },
    {
      rawLine: "date 2026-05-08",
      exactLine: "date [[fact:V0001|2026-05-08]]",
      partialLine: "date [[fact:V0001|2026-05-08]] ms",
      expectedValue: "-08 ms",
    },
    {
      rawLine: "mask -0x10",
      exactLine: "mask [[fact:V0001|-0x10]]",
      partialLine: "mask [[fact:V0001|-0x10]]\tms",
      expectedValue: "10\tms",
    },
    {
      rawLine: "timeout -4",
      exactLine: "timeout [[fact:Q0001|-4]]",
      partialLine: "timeout [[fact:Q0001|-4]]\tms",
      expectedValue: "-4\tms",
    },
    {
      rawLine: "frame -1920\tx +1080",
      exactLine: "frame [[fact:Q0001|-1920x+1080]]",
      partialLine: "frame [[fact:Q0001|-1920x+1080]]%",
      expectedValue: "+1080%",
    },
    {
      rawLine: "success +62.5",
      exactLine: "success [[fact:V0001|+62.5]]",
      partialLine: "success [[fact:V0001|+62.5]]%",
      expectedValue: "+62.5%",
    },
  ];

  for (const { rawLine, exactLine, partialLine, expectedValue } of cases) {
    const raw = `${baseOptions().sectionHeader}\n- ${rawLine}\n`;
    const catalog = buildFactCatalog(raw);
    const validateLine = (line) => validateAnnotatedReport(
      raw,
      `${baseOptions().sectionHeader}\n- ${line}\n`,
      catalog,
      baseOptions()
    ).validation;

    assert.strictEqual(validateLine(exactLine).status, "PASS", rawLine);
    const partial = validateLine(partialLine);
    assert.strictEqual(partial.status, "FAIL", rawLine);
    assert.ok(partial.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === expectedValue
    ), rawLine);
  }
});

test("schema v2 rejects dropped, flipped, and added numeric signs", () => {
  const signedRaw = `${baseOptions().sectionHeader}\n- 온도 -5 ms\n`;
  const signedCatalog = buildFactCatalog(signedRaw);
  const validateSigned = (surface) => validateAnnotatedReport(
    signedRaw,
    `${baseOptions().sectionHeader}\n- 온도 [[fact:Q0001|${surface}]]\n`,
    signedCatalog,
    baseOptions()
  ).validation;

  for (const surface of ["5 ms", "+5 ms"]) {
    const validation = validateSigned(surface);
    assert.strictEqual(validation.status, "FAIL");
    assert.ok(validation.issues.some((issue) => issue.code === "fact_value_mismatch"));
    assert.strictEqual(hasNonOverridableV2Issue(validation), true);
  }
  assert.strictEqual(validateSigned("-5 ms").status, "PASS");

  const unsignedRaw = `${baseOptions().sectionHeader}\n- 온도 5 ms\n`;
  for (const sign of ["-", "+"]) {
    const addedOutside = validateAnnotatedReport(
      unsignedRaw,
      `${baseOptions().sectionHeader}\n- 온도 ${sign}[[fact:Q0001|5 ms]]\n`,
      buildFactCatalog(unsignedRaw),
      baseOptions()
    ).validation;
    assert.strictEqual(addedOutside.status, "FAIL");
    assert.ok(addedOutside.issues.some(
      (issue) => issue.code === "unmarked_protected_fact" && issue.value === `${sign}5 ms`
    ));
  }
});

test("stored counted-version catalogs remain revalidatable without changing their IDs", () => {
  for (const [product, version, subject] of [['GLIBC','2.33','바이너리'], ['wpa_supplicant','2.12','리베이스']]) {
    const raw = `${baseOptions().sectionHeader}\n- ${product} ${version} ${subject}\n`;
    // Legacy catalog shape emitted before named_version was introduced. Never
    // rebuild saved artifacts merely to make their IDs match a new extractor.
    const catalog = {schemaVersion:1,facts:[{id:'Q0001',type:'counted_quantity',raw:version,
      semantic:{quantity:Number(version)},subject,allowedNormalizations:[]}]};
    const annotated = raw.replace(version,`[[fact:Q0001|${version}]]`);
    assert.equal(validateAnnotatedReport(raw,annotated,catalog,baseOptions()).validation.status,'PASS');
    assert.equal(validateAnnotatedReport(raw,annotated.replace(`|${version}`, '|9.99'),catalog,baseOptions()).validation.status,'FAIL');
  }
});

test("schema v2 requires hexadecimal signs inside exact protected markers", () => {
  const signedRaw = `${baseOptions().sectionHeader}\n- 값 -0xFF\n`;
  const signedCatalog = buildFactCatalog(signedRaw);
  const validateSigned = (surface) => validateAnnotatedReport(
    signedRaw,
    `${baseOptions().sectionHeader}\n- 값 [[fact:V0001|${surface}]]\n`,
    signedCatalog,
    baseOptions()
  ).validation;

  assert.strictEqual(validateSigned("-0xFF").status, "PASS");
  for (const surface of ["0xFF", "+0xFF"]) {
    const validation = validateSigned(surface);
    assert.strictEqual(validation.status, "FAIL");
    assert.ok(validation.issues.some((issue) => issue.code === "fact_value_mismatch"));
  }

  const unsignedRaw = `${baseOptions().sectionHeader}\n- 값 0xFF\n`;
  const addedOutside = validateAnnotatedReport(
    unsignedRaw,
    `${baseOptions().sectionHeader}\n- 값 -[[fact:V0001|0xFF]]\n`,
    buildFactCatalog(unsignedRaw),
    baseOptions()
  ).validation;
  assert.strictEqual(addedOutside.status, "FAIL");
  assert.ok(addedOutside.issues.some(
    (issue) => issue.code === "unmarked_protected_fact" && issue.value === "-0xFF"
  ));
  assert.strictEqual(hasNonOverridableV2Issue(addedOutside), true);
});

function validateDateToken(rawToken, outputToken = rawToken) {
  const raw = `${baseOptions().sectionHeader}\n- ${rawToken}\n`;
  const catalog = buildFactCatalog(raw);
  const dateFact = catalog.facts.find((fact) => /^\d{4}-\d{2}-\d{2}$/.test(fact.raw));
  assert.ok(dateFact, rawToken);
  const annotatedToken = outputToken.replace(
    dateFact.raw,
    `[[fact:${dateFact.id}|${dateFact.raw}]]`
  );
  return validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ${annotatedToken}\n`,
    catalog,
    baseOptions()
  ).validation;
}

test("schema v2 accepts a marked ISO date tail only inside the same source file token", () => {
  for (const token of [
    "docs/superpowers/plans/2026-11-04-weekly-best-effort-publish.md",
    "2026-11-04-weekly-best-effort-publish.md",
    "docs/2026-11-04-weekly-best-effort-publish",
  ]) {
    const validation = validateDateToken(token);
    assert.strictEqual(validation.status, "PASS", `${token}: ${JSON.stringify(validation.issues)}`);
  }
});

test("schema v2 accepts only the C2 backslash replacement immediately before a marked path date", () => {
  const source = String.raw`docs\2026-11-04-weekly-best-effort-publish.md`;
  const c2Copy = "docs∖2026-11-04-weekly-best-effort-publish.md";
  assert.strictEqual(validateDateToken(source, c2Copy).status, "PASS");

  for (const changed of [
    String.raw`docs\2026-11-04-weekly-best-effort-publish.md`.replace("weekly", "weekl∖y"),
    "docs∖2026-11-04-weekl∖y-best-effort-publish.md",
  ]) {
    assert.strictEqual(validateDateToken(source, changed).status, "FAIL", changed);
  }
});

test("schema v2 rejects date tails when the source file token is changed or ambiguous", () => {
  const source = "docs/superpowers/plans/2026-11-04-weekly-best-effort-publish.md";
  for (const changed of [
    "docs/superpowers/plans/2026-11-04-weekly-best-effort-preview.md",
    "other/superpowers/plans/2026-11-04-weekly-best-effort-publish.md",
    "docs/superpowers/plans/2026-11-04-weekly-best-effort-publish.txt",
  ]) {
    const validation = validateDateToken(source, changed);
    assert.strictEqual(validation.status, "FAIL", changed);
    assert.ok(validation.issues.some((issue) => issue.code === "unmarked_protected_fact"), changed);
  }

  const ambiguous = validateDateToken("2026-11-04-weekly-best-effort-publish");
  assert.strictEqual(ambiguous.status, "FAIL");
  assert.ok(ambiguous.issues.some((issue) => issue.code === "unmarked_protected_fact"));
});

test("schema v2 binds a date-tail exemption to the selected fact source location", () => {
  const first = "first/2026-11-04-weekly-alpha.md";
  const second = "second/2026-11-04-weekly-beta.md";
  const raw = `${baseOptions().sectionHeader}\n- ${first}\n- ${second}\n`;
  const catalog = buildFactCatalog(raw);
  const [firstDate, secondDate] = catalog.facts.filter(
    (fact) => fact.raw === "2026-11-04"
  );
  assert.ok(firstDate);
  assert.ok(secondDate);

  const borrowed = `${baseOptions().sectionHeader}\n- ${second.replace(
    secondDate.raw,
    `[[fact:${firstDate.id}|${firstDate.raw}]]`
  )}\n`;
  const borrowedValidation = validateAnnotatedReport(
    raw,
    borrowed,
    catalog,
    baseOptions()
  ).validation;
  assert.strictEqual(borrowedValidation.status, "FAIL");
  assert.ok(borrowedValidation.issues.some((issue) => issue.code === "unmarked_protected_fact"));

  const forgedCatalog = structuredClone(catalog);
  const forgedFact = forgedCatalog.facts.find((fact) => fact.id === firstDate.id);
  forgedFact.sourceLocation = { ...secondDate.sourceLocation };
  const forgedValidation = validateAnnotatedReport(
    raw,
    borrowed,
    forgedCatalog,
    baseOptions()
  ).validation;
  assert.strictEqual(forgedValidation.status, "FAIL");
  assert.ok(forgedValidation.issues.some((issue) => issue.code === "unmarked_protected_fact"));
});

test("schema v2 keeps non-file date suffixes and independent measurements protected", () => {
  for (const suffix of [" ms", "-ms"]) {
    const validation = validateDateToken("date 2026-05-08", `date 2026-05-08${suffix}`);
    assert.strictEqual(validation.status, "FAIL", suffix);
    assert.ok(validation.issues.some(
      (issue) => issue.code === "unmarked_protected_fact"
    ), suffix);
  }

  const path = "docs/2026-11-04-weekly.md";
  const raw = `${baseOptions().sectionHeader}\n- ${path}\n- timeout 30ms\n`;
  const catalog = buildFactCatalog(raw);
  const dateFact = catalog.facts.find((fact) => fact.raw === "2026-11-04");
  const measurementFact = catalog.facts.find((fact) => fact.raw === "30ms");
  assert.ok(dateFact);
  assert.ok(measurementFact);
  const markedPath = path.replace(dateFact.raw, `[[fact:${dateFact.id}|${dateFact.raw}]]`);
  const markedMeasurement = `[[fact:${measurementFact.id}|${measurementFact.raw}]]`;

  const preserved = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ${markedPath}\n- timeout ${markedMeasurement}\n`,
    catalog,
    baseOptions()
  ).validation;
  assert.strictEqual(preserved.status, "PASS", JSON.stringify(preserved.issues));

  const added = validateAnnotatedReport(
    raw,
    `${baseOptions().sectionHeader}\n- ${markedPath}\n- timeout ${markedMeasurement}\n- added 30ms\n`,
    catalog,
    baseOptions()
  ).validation;
  assert.strictEqual(added.status, "FAIL");
  assert.ok(added.issues.some(
    (issue) => issue.code === "unmarked_protected_fact" && issue.value === "30ms"
  ));
});


test("schema v2 accepts every source-bound C2 replacement inside the same date file token", () => {
  for (const token of [
    String.raw`C:\v1.2.3\2026-11-04-weekly.md`,
    String.raw`C:\\v1.2.3\\2026-11-04-weekly.md`,
    String.raw`C:\\\v1.2.3\\\2026-11-04-weekly.md`,
    String.raw`C:\99건\2026-11-04-weekly.md`,
  ]) {
    const raw = `${baseOptions().sectionHeader}\n- ${token}\n`;
    const catalog = buildFactCatalog(raw);
    const expanded = expandFactReferences(annotateFactReferences(raw, catalog), catalog);
    const result = validateAnnotatedReport(raw, expanded, catalog, baseOptions());
    assert.strictEqual(result.validation.status, "PASS", `${token}: ${JSON.stringify(result.validation.issues)}`);
    assert.strictEqual(result.cleanContent, raw);
  }
});

test("schema v2 rejects file-token substitutions without a matching claim in that same source token", () => {
  const token = String.raw`C:\root\v1.2.3\2026-11-04-weekly.md`;
  const other = String.raw`D:\root\v1.2.3\2026-11-04-other.md`;
  const raw = `${baseOptions().sectionHeader}\n- ${token}\n- ${other}\n`;
  const catalog = buildFactCatalog(raw);
  const versions = catalog.facts.filter(f => f.raw === "v1.2.3");
  assert.strictEqual(versions.length, 2);
  const firstLine = expandFactReferences(annotateFactReferences(raw, catalog), catalog).split("\n")[1];
  for (const changed of [
    firstLine.replace(String.raw`C:\root`, "C:∖root"),
    firstLine.replace(`fact:${versions[0].id}|`, `fact:${versions[1].id}|`),
    firstLine.replace("weekly.md", "weekly.txt"),
  ]) {
    const result = validateAnnotatedReport(raw, `${baseOptions().sectionHeader}\n${changed}\n`, catalog, baseOptions());
    assert.strictEqual(result.validation.status, "FAIL", changed);
    assert.ok(result.validation.issues.some(i => i.code === "unmarked_protected_fact"), changed);
  }
});
