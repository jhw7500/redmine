const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { buildSourceCoverageCatalog } = require("../source-coverage");
const { annotateSourceCoverageReferences } = require("../source-coverage");
const { buildFactCatalog } = require("../fact-catalog");
const { annotateFactReferences, expandFactReferences } = require("../fact-references");
const { validateV2ReportContract } = require("../report-contract");
const {
  buildSourceRecords,
  buildSelectionPrompt,
  buildFallbackSelection,
  depth3ThinGitIssues,
  fallbackDetailIssues,
  parseSourceSelection,
  retainSourceResults,
  replaceUndatedSourceItems,
  postprocessSourceSelection,
  renderSourceSelection,
} = require("../source-selection");

function fixture() {
  const rawContent = [
    '#### <span style="color:blue">조현우</span>', '',
    '- PIM', '  - Application', '    - 720p 모드에서만', '      - FPS 상한 30에서 60으로 변경',
    '    - [Notion] GLIBC 2.33 바이너리 차단',
    '- Wireless Lan', '  - Driver', '    - 오류 반환 경로 수정', '',
  ].join('\n');
  const snapshot = { rawContent, contentHash: 'snapshot', autoContent: { '{{APP}}': '- updated', '{{DRIVER}}': '- updated' } };
  const coverage = buildSourceCoverageCatalog(snapshot, {
    app: { parent: 'PIM', label: 'Application', templateKey: 'APP' },
    driver: { parent: 'Wireless Lan', label: 'Driver', templateKey: 'DRIVER' },
  });
  return { records: buildSourceRecords(snapshot, rawContent, coverage), rawContent };
}

const selection = () => ({sections:[
  { id:'C0001', groups:[{theme:'stability',items:[{id:'R0001',highlight:true}]}]},
  { id:'C0002', groups:[{theme:'stability',items:[{id:'R0003',highlight:false}]}]},
]});

test('record rendering preserves numeric conditions, source text, and parent scope', () => {
  const { records } = fixture();
  const selected = parseSourceSelection(JSON.stringify(selection()), records);
  const content = renderSourceSelection(records, selected);
  assert.match(content, /720p 모드에서만/);
  assert.match(content, /FPS 상한 30에서 60으로 변경/);
  assert.match(content, /<u>FPS 상한 30에서 60으로 변경<\/u>/);
  assert.match(content, /\n- Wireless Lan\n  - Driver/);
  assert.doesNotMatch(content, /GLIBC/);
});

test('configured commit-type headings do not become redundant semantic context', () => {
  const labels = [...Object.values(require('../../repo-config.json').commitTypes).map(type => type.label), '기타'];
  for (const label of labels) {
    const snapshot = {contentHash:'snapshot',autoContent:{'{{APP}}':'- updated'},rawContent:[
      '#### 조현우','- PIM','  - Application',`    - ${label}`,'      - 오류 반환 경로 개선','',
    ].join('\n')};
    const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
    const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
    assert.deepEqual(records.records[0].context,[],label);
    assert.match(renderSourceSelection(records,buildFallbackSelection(records)),/오류 반환 경로 개선/);
  }
});

test('ETC project names matching commit-type labels remain in the prompt and report', () => {
  for (const project of ['기타','개선']) {
    const snapshot = {contentHash:'snapshot',autoContent:{'{{ETC}}':'- updated'},rawContent:[
      '#### 조현우','- ETC',`  - ${project}`,'    - 오류 반환 경로 개선','',
    ].join('\n')};
    const coverage = buildSourceCoverageCatalog(snapshot,{etc:{parent:'ETC',label:null,templateKey:'ETC'}});
    const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
    assert.deepEqual(records.records[0].context.map(parent=>parent.text),[project]);
    assert.ok(buildSelectionPrompt(records,{env:{reportDepth:3}}).includes(`"text":"${project}"`));
    assert.ok(renderSourceSelection(records,buildFallbackSelection(records)).includes(`    - ${project}\n      - 오류 반환 경로 개선`));
  }
});

test('commit-type words deeper than the category grouping retain their source context', () => {
  const snapshot = {contentHash:'snapshot',autoContent:{'{{APP}}':'- updated'},rawContent:[
    '#### 조현우','- PIM','  - Application','    - 변경 범위','      - 개선','        - 오류 반환 경로 개선','',
  ].join('\n')};
  const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
  assert.deepEqual(records.records[0].context.map(parent=>parent.text),['변경 범위','개선']);
});

test('mixed Markdown bullet markers preserve conditions, facts and source coverage', () => {
  const rawContent = [
    '#### 조현우','* PIM','  + Application','    * 720p 모드에서만',
    '      + [Notion] FPS 상한 30에서 60으로 변경','',
  ].join('\n');
  const snapshot = {contentHash:'snapshot',rawContent,autoContent:{'{{APP}}':'- updated'}};
  const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  const catalog = buildFactCatalog(rawContent,[],{knownPaths:coverage.knownPaths});
  const source = annotateSourceCoverageReferences(annotateFactReferences(rawContent,catalog),coverage);
  const records = buildSourceRecords(snapshot,source,coverage);
  assert.equal(records.records.length,1);
  const rendered = expandFactReferences(renderSourceSelection(records,buildFallbackSelection(records)),catalog);
  const result = validateV2ReportContract(rawContent,rendered,catalog,coverage,{
    sectionHeader:'#### 조현우',knownPaths:coverage.knownPaths,repos:{},
  });
  assert.equal(result.validation.status,'PASS',JSON.stringify(result.validation.issues));
  assert.match(result.cleanContent,/720p 모드에서만/);
  assert.match(result.cleanContent,/FPS 상한 30에서 60으로 변경/);
});

test('a populated category without source records is rejected instead of inventing a status', () => {
  const snapshot = {contentHash:'snapshot',autoContent:{'{{APP}}':'- updated'},rawContent:[
    '#### 조현우','- PIM','  - Application','',
  ].join('\n')};
  const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  assert.equal(coverage.sections.length,1);
  assert.throws(()=>buildSourceRecords(snapshot,snapshot.rawContent,coverage),{code:'SOURCE_RECORDS_INVALID'});
});

test('selection rejects rewrites, unknown IDs, cross-category moves, duplicate IDs, and omissions', () => {
  const { records } = fixture();
  const cases = [
    value => {value.text='FPS 상한은 120';},
    value => {value.sections[0].groups[0].items[0].text='rewritten';},
    value => {value.sections[0].groups[0].items[0].id='R9999';},
    value => {value.sections[0].groups[0].items[0].id='R0003';},
    value => {value.sections[0].groups[0].items.push({id:'R0001',highlight:false});},
    value => {value.sections.pop();},
    value => {value.sections[0].groups=[];},
    value => {value.sections[0].groups[0].theme='완료';},
    value => {value.sections[0].groups[0].theme=['stability'];},
    value => {value.sections[0].groups[0].theme={toString:null};},
    value => {value.sections[0].groups[0].items[0].highlight='true';},
    value => {value.sections.push(value.sections[0]);},
  ];
  for (const mutate of cases) {
    const value = selection(); mutate(value);
    assert.throws(() => parseSourceSelection(JSON.stringify(value), records), {code:'SOURCE_SELECTION_INVALID'});
  }
  // 펜스는 벗겨지고 그 안의 내용이 검증된다 — 코드만 보면 이 구분이 드러나지 않아 메시지도 고정한다.
  assert.throws(() => parseSourceSelection('```json\n{}\n```', records),
    {code:'SOURCE_SELECTION_INVALID', message:'Expected sections only'});
});

test('selection parsing rejects an unterminated fence without superlinear backtracking', () => {
  const { records } = fixture();
  // \uc5f4\ub9ac\ub294 \ud39c\uc2a4 \ub4a4\uc5d0 \uac1c\ud589\ub9cc \uc774\uc5b4\uc9c0\uace0 \ub2eb\ud788\uc9c0 \uc54a\ub294 \uc785\ub825. \uc774\ucc28 \ubc31\ud2b8\ub798\ud0b9\uc774\uba74 \uc218 \ucd08 \uac78\ub9b0\ub2e4.
  const hostile = '```json\n' + '\n'.repeat(64000) + 'x';
  const started = process.hrtime.bigint();
  assert.throws(() => parseSourceSelection(hostile, records), {code:'SOURCE_SELECTION_INVALID'});
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(elapsedMs < 1000, `unterminated fence took ${elapsedMs.toFixed(1)}ms`);
});

test('selection parsing accepts a JSON body wrapped in a markdown code fence', () => {
  const { records } = fixture();
  const expected = parseSourceSelection(JSON.stringify(selection()), records);
  const fenced = '```json\n' + JSON.stringify(selection()) + '\n```';
  assert.deepEqual(parseSourceSelection(fenced, records), expected);
  assert.deepEqual(parseSourceSelection('```\n' + JSON.stringify(selection()) + '\n```', records), expected);
  // \ud39c\uc2a4\ub97c \ubc97\uaca8\ub3c4 \ub0b4\uc6a9 \uac80\uc99d\uc740 \uadf8\ub300\ub85c\ub2e4.
  assert.throws(() => parseSourceSelection('```json\n{"sections":[]}\n```', records), {code:'SOURCE_SELECTION_INVALID'});
});

function depthThreeFixture() {
  const sections = Array.from({length:4},(_,index)=>({
    id:`C${String(index+1).padStart(4,'0')}`,
    path:['PIM',`Section ${index+1}`],headings:['PIM',`Section ${index+1}`],
  }));
  const records = sections.flatMap((section,sectionIndex)=>Array.from({length:9},(_,itemIndex)=>{
    const number = sectionIndex*9+itemIndex+1;
    return {id:`R${String(number).padStart(4,'0')}`,sectionId:section.id,text:`항목 ${number}`,
      annotatedText:`항목 ${number}`,context:[],continuations:[]};
  }));
  return {heading:'#### 조현우',sections,records};
}

function selectionWithCounts(catalog, counts) {
  const themes = ['stability','verification','delivery'];
  return {sections:catalog.sections.map((section,index)=>{
    const items = catalog.records.filter(record=>record.sectionId===section.id).slice(0,counts[index]);
    return {id:section.id,groups:Array.from({length:Math.ceil(items.length/3)},(_,groupIndex)=>({
      theme:themes[groupIndex],items:items.slice(groupIndex*3,groupIndex*3+3)
        .map(record=>({id:record.id,highlight:false})),
    }))};
  })};
}

test('depth 3 validates 24 to 32 work items overall without equal per-section quotas', () => {
  const records = depthThreeFixture();
  assert.throws(()=>parseSourceSelection(
    JSON.stringify(selectionWithCounts(records,[1,3,3,4])),records,undefined,3
  ),{code:'SOURCE_SELECTION_INVALID'});
  for (const counts of [[1,5,9,9],[5,9,9,9]]) {
    const selected = selectionWithCounts(records,counts);
    assert.deepEqual(parseSourceSelection(JSON.stringify(selected),records,undefined,3),selected);
  }
  assert.throws(()=>parseSourceSelection(
    JSON.stringify(selectionWithCounts(records,[6,9,9,9])),records,undefined,3
  ),{code:'SOURCE_SELECTION_INVALID'});
});

// One section spread over all four themes; sizes are the item counts per theme.
function useFourThemes(selection, catalog, sectionIndex, sizes) {
  const ids = catalog.records.filter(record => record.sectionId === catalog.sections[sectionIndex].id).map(record => record.id);
  selection.sections[sectionIndex].groups = ['stability', 'implementation', 'verification', 'delivery'].map((theme, index) => ({
    theme, items: ids.splice(0, sizes[index]).map(id => ({ id, highlight: false })),
  }));
  return selection;
}

test('a section may use all four themes of any size but never more than nine items', () => {
  const catalog = depthThreeFixture();
  catalog.records.push({ ...catalog.records[0], id: 'R0037', text: '항목 37', annotatedText: '항목 37' });
  for (const sizes of [[3, 2, 1, 1], [3, 3, 2, 1], [2, 2, 1, 4], [1, 1, 1, 6]]) {
    const selected = useFourThemes(selectionWithCounts(catalog, [1, 7, 7, 7]), catalog, 0, sizes);
    assert.deepEqual(parseSourceSelection(JSON.stringify(selected), catalog, undefined, 3), selected);
    const report = renderSourceSelection(catalog, selected, { reportDepth: 3 });
    for (const heading of ['안정성', '구현·연동', '검증·분석', '빌드·배포']) assert.ok(report.includes(heading), heading);
    const lines = report.split('\n').map(line => line.trim());
    for (const { id } of selected.sections[0].groups.flatMap(group => group.items)) {
      assert.equal(lines.filter(line => line === `- ${catalog.records.find(record => record.id === id).text}`).length, 1, id);
    }
  }
  const ten = useFourThemes(selectionWithCounts(catalog, [1, 7, 7, 7]), catalog, 0, [3, 3, 3, 1]);
  assert.throws(() => parseSourceSelection(JSON.stringify(ten), catalog, undefined, 3),
    { code: 'SOURCE_SELECTION_INVALID', message: 'Expected at most nine source items per section' });
  const empty = useFourThemes(selectionWithCounts(catalog, [1, 7, 7, 7]), catalog, 0, [3, 3, 1, 0]);
  assert.throws(() => parseSourceSelection(JSON.stringify(empty), catalog, undefined, 3),
    { code: 'SOURCE_SELECTION_INVALID', message: 'Expected source items' });
  assert.match(buildSelectionPrompt(catalog, { env: { reportDepth: 3 } }),
    /section별 1~4개 theme, section별 최대 9개 항목을 선택한다\. 항목이 없는 theme은 쓰지 않는다\. 제외할 항목뿐인 section에서도 항목을 하나 이상 고르며, groups를 비우지 않는다\./);
});

test('depth 3 prompt and fallback target 24 work items rather than counting headings', () => {
  const records = depthThreeFixture();
  const fallback = buildFallbackSelection(records,3);
  const selectedCount = fallback.sections.flatMap(section=>section.groups)
    .flatMap(group=>group.items).length;
  assert.equal(selectedCount,24);
});

test('the prompt states a lower total than the parser accepts, so a small overshoot is still valid', () => {
  const catalog = depthThreeFixture();
  const prompt = buildSelectionPrompt(catalog, { env: { reportDepth: 3 } });
  assert.match(prompt, /전체 실제 업무 항목 24~30개를 선택한다\. [^\n]*직접 세어 30개를 넘으면/);
  const full = selectionWithCounts(catalog, [8, 8, 8, 8]);
  assert.deepEqual(parseSourceSelection(JSON.stringify(full), catalog, undefined, 3), full);
  const few = { ...catalog, records: catalog.records.filter((_, index) => index % 9 < 6) };
  const count = few.records.length;
  assert.ok(count <= 24, `${count}`);
  assert.match(buildSelectionPrompt(few, { env: { reportDepth: 3 } }), new RegExp(`전체 실제 업무 항목 ${count}~${count}개를`));
});

test('depth 3 fallback preserves late and unevenly distributed detail records before filling titles', () => {
  const catalog = depthThreeFixture();
  const details = catalog.records.slice(1,9);
  for (const record of details) record.continuations = [{text:'↳ 원인: 입력 경계 불일치',annotatedText:'↳ 원인: 입력 경계 불일치'}];
  const late = {...catalog.records[0],id:'R0037',text:'늦게 수집된 상세',annotatedText:'늦게 수집된 상세',
    continuations:[{text:'↳ 수정: 경계 통일',annotatedText:'↳ 수정: 경계 통일'},
      {text:'↳ 검증: 재현 시험 통과',annotatedText:'↳ 검증: 재현 시험 통과'}]};
  catalog.records.push(late);
  const before = JSON.stringify(catalog);
  const selected = buildFallbackSelection(catalog,3);
  const ids = selected.sections.flatMap(section=>section.groups.flatMap(group=>group.items.map(item=>item.id)));
  for (const record of [...details,late]) assert.ok(ids.includes(record.id),`missing ${record.id}`);
  assert.equal(ids.length,24);
  assert.deepEqual(parseSourceSelection(JSON.stringify(selected),catalog,undefined,3),selected);
  assert.deepEqual(buildFallbackSelection(catalog,'3'),selected);
  assert.equal(JSON.stringify(catalog),before);
  const rendered = renderSourceSelection(catalog,selected,{fallback:true,reportDepth:3});
  for (const line of late.continuations) assert.ok(rendered.includes(line.text));
});

test('depth 3 fallback grows beyond its minimum to retain details and parent explanations', () => {
  const catalog = depthThreeFixture();
  const details = catalog.records.filter((record,index)=>index%9<7);
  for (const record of details) record.context = [{text:'장치 조건',annotatedText:'장치 조건',
    continuations:[{text:'외부 전원 연결 시에만 적용',annotatedText:'외부 전원 연결 시에만 적용'}]}];
  const selected = buildFallbackSelection(catalog,3);
  const ids = selected.sections.flatMap(section=>section.groups.flatMap(group=>group.items.map(item=>item.id)));
  assert.deepEqual(new Set(ids),new Set(details.map(record=>record.id)));
  assert.equal(ids.length,28);
  assert.doesNotThrow(()=>renderSourceSelection(catalog,selected,{fallback:true,reportDepth:3}));
});

test('detail prioritization does not change other fallback depths or ordinary AI selections', () => {
  const catalog = depthThreeFixture();
  const original = [undefined,1,2,4].map(depth=>buildFallbackSelection(catalog,depth));
  for (const record of catalog.records.slice(6)) record.continuations = [{text:'상세 설명',annotatedText:'상세 설명'}];
  assert.deepEqual([undefined,1,2,4].map(depth=>buildFallbackSelection(catalog,depth)),original);
  const ai = selectionWithCounts(catalog,[6,6,6,6]);
  assert.deepEqual(parseSourceSelection(JSON.stringify(ai),catalog,undefined,3),ai);
});

test('weekly selections retain a sourced packet queue change within the report limits', () => {
  const catalog = depthThreeFixture();
  const sectionId = catalog.sections[0].id;
  const queueText = 'CHANGELOG 2.0.1 · 바뀌는 점 — '
    + '`feature.enabled=true`·`engine=x`인 브리지에서 송신 큐가 1,000에서 100패킷으로 줄어든다.';
  catalog.records.push({
    ...catalog.records[0], id: 'R0037', text: queueText, annotatedText: queueText,
  });
  const priorityId = 'R0037';
  const ids = groups => groups.flatMap(group => group.items.map(item => item.id));

  for (const [depth, counts] of [[2, [6, 6, 6, 6]], [3, [8, 7, 7, 7]]]) {
    const selection = selectionWithCounts(catalog, counts);
    const first = selection.sections.find(section => section.id === sectionId);
    first.groups[0].items[0].highlight = true;
    const highlight = first.groups[0].items[0].id;
    retainSourceResults(selection, catalog, depth);
    assert.ok(ids(first.groups).includes(priorityId));
    assert.ok(first.groups[0].items.some(item => item.id === highlight && item.highlight));
    assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, depth), selection);
    assert.ok(renderSourceSelection(catalog, selection, { reportDepth: depth }).includes(queueText));
    const once = JSON.stringify(selection);
    retainSourceResults(selection, catalog, depth);
    assert.equal(JSON.stringify(selection), once);
  }
});

test('queue selection leaves incomplete source notes and required fallback detail alone', () => {
  const catalog = depthThreeFixture();
  const selections = selectionWithCounts(catalog, [8, 8, 8, 8]);
  const original = JSON.stringify(selections);
  const text = 'CHANGELOG 2.0.1 · 변경 — 송신 큐 길이가 1000 패킷에서 100 패킷으로 줄어든다';
  const last = { ...catalog.records[0], id: 'R0037', text: text + '…' };
  catalog.records.push(last);
  retainSourceResults(selections, catalog, 3);
  assert.equal(JSON.stringify(selections), original);
  last.text = text + '.';
  for (const record of catalog.records) record.continuations = [{ text: '↳ 검증: 시험 통과' }];
  retainSourceResults(selections, catalog, 3, { fallback: true });
  assert.equal(JSON.stringify(selections), original);
});

test('a retained queue change replaces an item when four themes already hold nine items', () => {
  const catalog = depthThreeFixture();
  const text = 'CHANGELOG 2.0.1 · 변경 — 송신 큐 길이가 1000 패킷에서 100 패킷으로 줄어든다.';
  catalog.records.push({ ...catalog.records[0], id: 'R0037', text, annotatedText: text });
  // 30 of at most 32 items: only the section limit stops a tenth item.
  const selection = useFourThemes(selectionWithCounts(catalog, [1, 7, 7, 7]), catalog, 0, [3, 3, 2, 1]);
  retainSourceResults(selection, catalog, 3);
  const items = selection.sections[0].groups.flatMap(group => group.items.map(item => item.id));
  assert.ok(items.includes('R0037'));
  assert.equal(items.length, 9);
  assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, 3), selection);
});

// Records appended after the 9 base records of a section, so selectionWithCounts
// never selects them: only retention can bring them into a selection.
// String continuations are Notion summaries; { text } ones are required detail.
function retentionFixture(records) {
  const catalog = depthThreeFixture();
  const line = entry => typeof entry === 'string'
    ? { text: entry, annotatedText: entry, kind: 'notion_summary' } : { ...entry, annotatedText: entry.text };
  for (const [id, sectionIndex, text, continuations] of records) {
    catalog.records.push({ id, sectionId: catalog.sections[sectionIndex].id, text, annotatedText: text,
      context: [], continuations: continuations.map(line) });
  }
  return catalog;
}
const retainedCpu = kind => `↳ 출처 요약: ${kind} CPU 실측 · 보드 전체 4코어 기준, 가상 시험 12% 에서 7% 로 비교`;
const retainedQueue = 'CHANGELOG 2.0.1 · 변경 — 송신 큐 길이가 1000 패킷에서 100 패킷으로 줄어든다';
const undatedHold = '↳ 출처 요약: 가상 장비 연동 보류';
// Below the maximum (append) and at the maximum (swap), with and without fallback.
const retentionCases = [[2, [4, 4, 4, 4]], [2, [6, 6, 6, 6]], [3, [8, 7, 7, 7]], [3, [8, 8, 8, 8]]]
  .flatMap(([depth, counts]) => [false, true].map(fallback => ({ depth, counts, fallback })));
const selectedIds = selection => selection.sections.flatMap(section => section.groups.flatMap(group => group.items.map(item => item.id)));

test('weekly selections do not inject CPU or queue results whose source has an undated hold', () => {
  for (const { depth, counts, fallback } of retentionCases) {
    const label = `depth=${depth} counts=${counts} fallback=${fallback}`;
    const catalog = retentionFixture([
      ['R0037', 0, '[Notion] 성능 비교 기록', [undatedHold, retainedCpu('영상')]],
      ['R0038', 1, retainedQueue, [undatedHold]],
      // The first capture candidate is undated; the next one of the same kind is used.
      ['R0039', 2, '[Notion] 캡처 비교 기록', [undatedHold, retainedCpu('사진 캡처')]],
      ['R0040', 2, '[Notion] 캡처 재측정 기록', [retainedCpu('사진 캡처')]],
    ]);
    const selection = selectionWithCounts(catalog, counts);
    const sections = JSON.stringify(selection.sections.slice(0, 2));
    retainSourceResults(selection, catalog, depth, { fallback });
    const ids = selectedIds(selection);
    for (const id of ['R0037', 'R0038', 'R0039']) assert.ok(!ids.includes(id), `${label}: ${id} injected`);
    assert.ok(ids.includes('R0040'), `${label}: R0040 missing from ${ids}`);
    assert.equal(JSON.stringify(selection.sections.slice(0, 2)), sections, label);
    assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, depth), selection);
    // Replacement exempts retained records, so it must have nothing left to fix.
    assert.deepEqual(replaceUndatedSourceItems(selection, catalog, depth, { fallback }), [], label);
    assert.doesNotMatch(renderSourceSelection(catalog, selection, { reportDepth: depth }), /가상 장비 연동 보류/, label);
  }
});

test('weekly selections still inject CPU and queue results without an undated hold', () => {
  for (const { depth, counts, fallback } of retentionCases) {
    const label = `depth=${depth} counts=${counts} fallback=${fallback}`;
    const catalog = retentionFixture([
      ['R0037', 0, '[Notion] 성능 비교 기록', [retainedCpu('영상')]],
      ['R0038', 1, retainedQueue, []],
      ['R0039', 2, '[Notion] 캡처 비교 기록', [retainedCpu('사진 캡처')]],
      ['R0040', 3, '[Notion] 일정 비교 기록', ['↳ 출처 요약: 가상 장비 연동 (2026-12-01 기준 보류)', retainedCpu('영상')]],
    ]);
    const selection = selectionWithCounts(catalog, counts);
    retainSourceResults(selection, catalog, depth, { fallback });
    const ids = selectedIds(selection);
    for (const id of ['R0037', 'R0038', 'R0039', 'R0040']) assert.ok(ids.includes(id), `${label}: ${id} missing from ${ids}`);
    assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, depth), selection);
  }
});

test('replacement trades undated CPU and queue results, preferring a clean record of the same kind', () => {
  for (const { depth, counts, fallback } of retentionCases) {
    const label = `depth=${depth} counts=${counts} fallback=${fallback}`;
    const catalog = retentionFixture([
      ['R0037', 0, '[Notion] 성능 비교 기록', [undatedHold, retainedCpu('영상')]],
      // Ranks above the same-kind record by compactPriority alone.
      ['R0038', 0, '[Notion] 가상 시험 30 fps 실측 달성', []],
      ['R0039', 0, '[Notion] 성능 재측정 기록', [retainedCpu('영상')]],
      // Required detail: depth-3 fallback used to keep this undated record.
      ['R0040', 1, retainedQueue, [{ text: undatedHold }]],
    ]);
    const selection = selectionWithCounts(catalog, counts);
    selection.sections[0].groups[0].items[0].id = 'R0037';
    selection.sections[1].groups[0].items[0].id = 'R0040';
    assert.deepEqual(replaceUndatedSourceItems(selection, catalog, depth, { fallback }),
      [{ from: 'R0037', to: 'R0039' }, { from: 'R0040', to: 'R0010' }], label);
    assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, depth), selection);
  }
});

test('an undated retained result does not satisfy its kind and leaves the selection', () => {
  for (const { depth, counts, fallback } of retentionCases) {
    const label = `depth=${depth} counts=${counts} fallback=${fallback}`;
    const catalog = retentionFixture([
      ['R0037', 0, '[Notion] 성능 비교 기록', [undatedHold, retainedCpu('영상')]],
      ['R0038', 0, '[Notion] 성능 재측정 기록', [retainedCpu('영상')]],
      ['R0039', 1, retainedQueue, [{ text: undatedHold }]],
    ]);
    const selection = selectionWithCounts(catalog, counts);
    selection.sections[0].groups[0].items[0].id = 'R0037';
    selection.sections[1].groups[0].items[0].id = 'R0039';
    retainSourceResults(selection, catalog, depth, { fallback });
    replaceUndatedSourceItems(selection, catalog, depth, { fallback });
    const ids = selectedIds(selection);
    assert.ok(ids.includes('R0038'), `${label}: clean R0038 missing from ${ids}`);
    for (const id of ['R0037', 'R0039']) assert.ok(!ids.includes(id), `${label}: undated ${id} still selected`);
    assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, depth), selection);
    assert.doesNotMatch(renderSourceSelection(catalog, selection, { reportDepth: depth }), /가상 장비 연동 보류/, label);
  }
});

test('production post-processing preserves the only clean retained result in a small section', () => {
  const record = (id, continuations) => ({
    id, sectionId: 'C0001', text: '[Notion] 성능 비교 기록', annotatedText: '[Notion] 성능 비교 기록',
    context: [], continuations: continuations.map(text => ({ text, annotatedText: text, kind: 'notion_summary' })),
  });
  const catalog = {
    sections: [{ id: 'C0001', path: ['PIM'] }],
    records: [
      record('R0001', [undatedHold, retainedCpu('영상')]),
      record('R0002', [retainedCpu('영상')]),
    ],
  };
  const selection = { sections: [{
    id: 'C0001', groups: [{ theme: 'verification', items: [{ id: 'R0001', highlight: false }] }],
  }] };

  postprocessSourceSelection(selection, catalog, 2);

  assert.deepEqual(selectedIds(selection), ['R0002']);
});

test('depth-3 fallback detail check does not require undated retained results', () => {
  const catalog = retentionFixture([
    ['R0037', 0, retainedQueue, [{ text: undatedHold }]],
    ['R0038', 1, '[Notion] 장비 점검 기록', [{ text: undatedHold }]],
    ['R0039', 2, '[Notion] 성능 비교 기록', [{ text: '↳ 검증: 가상 시험 통과' }, retainedCpu('영상')]],
  ]);
  const evidence = { origin: 'deterministic_fallback', selection: selectionWithCounts(catalog, [8, 8, 8, 8]) };
  assert.deepEqual(fallbackDetailIssues(catalog, evidence, 3).map(issue => issue.id), ['R0038', 'R0039']);
});

test('undated records stay where today\'s rules keep them', () => {
  for (const { depth, counts, fallback } of retentionCases) {
    const label = `depth=${depth} counts=${counts} fallback=${fallback}`;
    // Depth-3 fallback still keeps an undated detail record that is not a retained result.
    const detail = retentionFixture([['R0037', 1, '[Notion] 장비 점검 기록', [{ text: undatedHold }]]]);
    const kept = selectionWithCounts(detail, counts);
    kept.sections[1].groups[0].items[0].id = 'R0037';
    const keptReplacements = replaceUndatedSourceItems(kept, detail, depth, { fallback });
    assert.deepEqual(keptReplacements, depth === 3 && fallback ? [] : [{ from: 'R0037', to: 'R0010' }], label);
    // A section without any clean record keeps its undated records, so the report stays blocked.
    const full = depthThreeFixture();
    for (const item of full.records.slice(0, 9)) Object.assign(item, { text: '[Notion] 성능 비교 기록', annotatedText: '[Notion] 성능 비교 기록',
      continuations: [undatedHold, retainedCpu('영상')].map(text => ({ text, annotatedText: text, kind: 'notion_summary' })) });
    // Same total as `counts`, with every record of the first section selected.
    const rest = counts.reduce((sum, count) => sum + count, 0) - 9;
    const selection = selectionWithCounts(full, [9, ...[0, 1, 2].map(index => Math.floor(rest / 3) + (index < rest % 3 ? 1 : 0))]);
    assert.ok(selectedIds(selection).includes('R0009'), label);
    retainSourceResults(selection, full, depth, { fallback });
    assert.deepEqual(replaceUndatedSourceItems(selection, full, depth, { fallback }), [], label);
    assert.ok(selectedIds(selection).includes('R0009'), label);
  }
});

test('an undated hold without a clean substitute in its section leaves the selection', () => {
  // The first section has two records, both selected; the second one is an undated hold.
  const small = () => {
    const catalog = depthThreeFixture();
    catalog.records.splice(2, 7);
    Object.assign(catalog.records[1], { text: '가상 장비 교체 시험 보류 (2026-12-01)', annotatedText: '가상 장비 교체 시험 보류 (2026-12-01)' });
    return catalog;
  };
  const held = 'R0002';
  // Fallback depth 3 is covered above: only its detail records are exempt from replacement.
  for (const [depth, fallback, above, minimum] of [
    [2, false, [2, 5, 5, 5], [2, 5, 5, 4]], [2, true, [2, 5, 5, 5], [2, 5, 5, 4]],
    [3, false, [2, 8, 8, 7], [2, 8, 7, 7]], [3, true, [2, 8, 8, 7], [2, 8, 7, 7]],
  ]) {
    const label = `depth=${depth} fallback=${fallback}`;
    const run = (catalog, counts) => {
      const selection = selectionWithCounts(catalog, counts);
      assert.ok(selectedIds(selection).includes(held), label);
      return { selection, replacements: replaceUndatedSourceItems(selection, catalog, depth, { fallback }) };
    };
    const valid = (catalog, selection) => {
      assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, depth), selection, label);
      assert.doesNotMatch(renderSourceSelection(catalog, selection, { reportDepth: depth }), /교체 시험 보류/, label);
    };

    const roomy = small();
    const removed = run(roomy, above);
    assert.deepEqual(removed.replacements, [{ from: held, to: null }], label);
    assert.equal(selectedIds(removed.selection).length, above.reduce((sum, count) => sum + count, 0) - 1, label);
    valid(roomy, removed.selection);

    // At the report minimum a clean record of another section takes the free place.
    const tight = small();
    const moved = run(tight, minimum);
    assert.equal(moved.replacements.length, 1, label);
    const filler = tight.records.find(item => item.id === moved.replacements[0].to);
    assert.notEqual(filler.sectionId, tight.records[1].sectionId, label);
    assert.equal(selectedIds(moved.selection).length, minimum.reduce((sum, count) => sum + count, 0), label);
    valid(tight, moved.selection);

    // Without any clean record left to fill the minimum, the selection stays as it was.
    const exhausted = small();
    const before = selectionWithCounts(exhausted, minimum);
    for (const item of exhausted.records) {
      if (!selectedIds(before).includes(item.id)) Object.assign(item, { text: '가상 시험 보류', annotatedText: '가상 시험 보류' });
    }
    const kept = run(exhausted, minimum);
    assert.deepEqual(kept.replacements, [], label);
    assert.deepEqual(kept.selection, before, label);
  }
});

test('a replacement from another section skips a section that already holds nine items', () => {
  const catalog = depthThreeFixture();
  catalog.records.splice(2, 7);
  const held = '가상 장비 교체 시험 보류 (2026-12-01)';
  Object.assign(catalog.records[1], { text: held, annotatedText: held });
  // The best candidate belongs to the full second section.
  const best = '가상 입력 30 fps 실측 달성';
  catalog.records.push({ ...catalog.records[2], id: 'R0037', text: best, annotatedText: best });
  const selection = useFourThemes(selectionWithCounts(catalog, [2, 1, 7, 6]), catalog, 1, [3, 3, 2, 1]);
  const [moved, ...others] = replaceUndatedSourceItems(selection, catalog, 3);
  assert.deepEqual(others, []);
  assert.equal(moved.from, 'R0002');
  assert.equal(catalog.records.find(record => record.id === moved.to).sectionId, catalog.sections[2].id);
  assert.deepEqual(parseSourceSelection(JSON.stringify(selection), catalog, undefined, 3), selection);
});

test('selection rejects disabled or excessive highlights across all sections', () => {
  const {records} = fixture();
  const value = selection();
  value.sections[1].groups[0].items[0].highlight = true;
  const json = JSON.stringify(value);
  assert.throws(()=>parseSourceSelection(json,records,{enabled:false,maxLines:0}),{code:'SOURCE_SELECTION_INVALID'});
  assert.throws(()=>parseSourceSelection(json,records,{enabled:true,maxLines:1}),{code:'SOURCE_SELECTION_INVALID'});
  assert.deepEqual(parseSourceSelection(json,records,{enabled:true,maxLines:2}),value);
  assert.deepEqual(parseSourceSelection(json,records,{enabled:true,maxLines:0}),value);
  assert.throws(()=>renderSourceSelection(records,value,{leaderHighlight:{enabled:false,maxLines:0}}),{code:'SOURCE_SELECTION_INVALID'});
});

test('highlight prompts use domain-neutral criteria when guidance is absent or blank', () => {
  const {records} = fixture();
  for (const guidance of [undefined, '', ' \n ', null, 42]) {
    const prompt = buildSelectionPrompt(records, {
      env:{reportDepth:3},reportFilter:{leaderHighlight:{enabled:true,maxLines:2,guidance}},
    }).split('원본 레코드:')[0];
    assert.doesNotMatch(prompt, /PIM|Wireless Lan/);
    assert.match(prompt, /주요 성과|마일스톤/);
    assert.match(prompt, /장애|일정 리스크/);
    assert.match(prompt, /최대 2개/);
  }
});

test('highlight prompts follow configured eligible domains without adding a fixed restriction', () => {
  const {records} = fixture();
  const guidance = 'ETC의 주간보고 자동화 성과만 강조한다.';
  const prompt = buildSelectionPrompt(records, {
    env:{reportDepth:3},reportFilter:{leaderHighlight:{enabled:true,maxLines:1,guidance:`  ${guidance}  `}},
  }).split('원본 레코드:')[0];
  assert.ok(prompt.includes(`\n${guidance}\n`));
  assert.doesNotMatch(prompt, /PIM|Wireless Lan/);
  assert.match(prompt, /최대 1개/);
});

test('parent and category continuation conditions remain in records, prompt, and report', () => {
  const snapshot = {contentHash:'snapshot', autoContent:{'{{APP}}':'- updated'}, rawContent:[
    '#### 조현우', '- PIM', '  - Application', '    승인된 장치에만 적용',
    '    - 펌웨어 변경', '      외부 전원 연결 시에만 적용', '      - 업데이트 완료', '',
  ].join('\n')};
  const coverage = buildSourceCoverageCatalog(snapshot, {app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  const records = buildSourceRecords(snapshot, snapshot.rawContent, coverage);
  const content = renderSourceSelection(records, buildFallbackSelection(records));
  const prompt = buildSelectionPrompt(records, {env:{reportDepth:3}});
  for (const condition of ['외부 전원 연결 시에만 적용', '승인된 장치에만 적용']) {
    assert.ok(JSON.stringify(records).includes(condition));
    assert.ok(content.includes(condition));
    assert.ok(prompt.includes(condition));
  }
});

test('parent paragraphs before, between and after children qualify every selected descendant', () => {
  for (const position of [0,1,2]) {
    const children = ['      - 업데이트 완료', '      - 오류 반환 개선'];
    children.splice(position,0,'','      승인된 장치에만 적용','');
    const snapshot = {contentHash:'snapshot',autoContent:{'{{APP}}':'- updated'},rawContent:[
      '#### 조현우','- PIM','  - Application','    - 펌웨어 변경',...children,'',
    ].join('\n')};
    const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
    const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
    for (const record of records.records) {
      assert.ok(JSON.stringify(record.context).includes('승인된 장치에만 적용'),`position=${position}, record=${record.id}`);
      const selected = {sections:[{id:'C0001',groups:[{theme:'verification',items:[{id:record.id,highlight:false}]}]}]};
      assert.match(renderSourceSelection(records,selected),/승인된 장치에만 적용/);
    }
    assert.match(buildSelectionPrompt(records,{env:{reportDepth:3}}),/승인된 장치에만 적용/);
  }
});

test('two parents with the same title keep their own conditions, and one shared condition is printed once', () => {
  const render = (first, second, options) => {
    const snapshot = {contentHash:'snapshot',autoContent:{'{{APP}}':'- updated'},rawContent:[
      '#### 조현우','- PIM','  - Application',
      '    - 저온 시험',`      조건: ${first}`,'      - 항목 가',
      '    - 저온 시험',`      조건: ${second}`,'      - 항목 나','',
    ].join('\n')};
    const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
    // Each number has its own fact marker, so equal conditions are equal only as source text.
    const catalog = buildFactCatalog(snapshot.rawContent);
    const records = buildSourceRecords(snapshot,annotateFactReferences(snapshot.rawContent,catalog),coverage);
    const items = records.records.map(({id}) => ({id,highlight:false}));
    const rendered = renderSourceSelection(records,{sections:[{id:'C0001',groups:[{theme:'verification',items}]}]},options);
    const byId = new Map(catalog.facts.map(fact => [fact.id,fact.raw]));
    return rendered.replace(/\[\[fact:([^\]]+)\]\]/g,(_marker,id) => byId.get(id));
  };
  for (const options of [{}, {renderVersion:2,reportDepth:2}]) {
    const own = render('-20도 챔버','상온 재시험',options);
    assert.match(own,/저온 시험\n\s+조건: -20도 챔버\n\s+- 항목 가\n\s+- 저온 시험\n\s+조건: 상온 재시험\n\s+- 항목 나/);
    const shared = render('-20도 챔버','-20도 챔버',options);
    assert.match(shared,/저온 시험\n\s+조건: -20도 챔버\n\s+- 항목 가\n\s+- 항목 나/);
  }
});

test('leaf-only prose is not inherited by a sibling and ambiguous outdents fail closed', () => {
  const snapshot = {contentHash:'snapshot',autoContent:{'{{APP}}':'- updated'},rawContent:[
    '#### 조현우','- PIM','  - Application','    - 펌웨어 변경',
    '      - 업데이트 완료','        이 업데이트만 제한','      - 오류 반환 개선','',
  ].join('\n')};
  const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
  assert.match(JSON.stringify(records.records[0]),/이 업데이트만 제한/);
  assert.doesNotMatch(JSON.stringify(records.records[1]),/이 업데이트만 제한/);
  for (const replacement of ['      이 업데이트만 제한','이 업데이트만 제한']) {
    const ambiguous = {...snapshot,rawContent:snapshot.rawContent.replace('        이 업데이트만 제한',replacement)};
    assert.throws(()=>buildSourceRecords(ambiguous,ambiguous.rawContent,coverage),{code:'SOURCE_RECORDS_INVALID'});
  }
});

test('collector arrow continuations stay bound to their commit despite legacy indentation', () => {
  const snapshot = {contentHash:'snapshot',autoContent:{'{{APP}}':'- updated'},rawContent:[
    '#### 조현우','- PIM','  - Application','    - 수정',
    '      - fix(setup): readiness 변경','  ↳ cam_state는 부팅마다 초기화',
    '  ↳ 초기화 이후에만 점검','      - fix(plan): 중단 처리','',
  ].join('\n')};
  const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
  assert.match(JSON.stringify(records.records[0]),/cam_state는 부팅마다 초기화/);
  assert.match(JSON.stringify(records.records[0]),/초기화 이후에만 점검/);
  assert.doesNotMatch(JSON.stringify(records.records[1]),/cam_state|초기화 이후/);
  const selected = {sections:[{id:'C0001',groups:[{theme:'stability',items:[{id:'R0001',highlight:false}]}]}]};
  assert.match(renderSourceSelection(records,selected),/↳ cam_state는 부팅마다 초기화/);
});

test('depth3 carries structured PR evidence for PIM app and camera without changing WLAN changelog input', () => {
  const rawContent = [
    '#### 조현우',
    '- PIM',
    '  - Application',
    '    - 스트림 복구 상태 안정화',
    '  ↳ 목적: 재시작 후 유효한 스트림 상태만 복원한다',
    '  ↳ 변경: 오래된 런타임 값을 거부한다',
    '  ↳ 검증: node --test 12/12 PASS',
    '  - Camera Driver',
    '    - 센서 초기화 순서 안정화',
    '  ↳ 목적: 전원 복구 후 센서 준비 실패를 방지한다',
    '  ↳ 변경: 준비 완료 뒤에만 스트림을 시작한다',
    '  ↳ 검증: 실기 4/4 PASS',
    '- Wireless Lan',
    '  - Driver',
    '    - CHANGELOG 1.2.3 · 안정화 — 기존 연결 복구 정책을 유지한다',
    '',
  ].join('\n');
  const snapshot = {
    contentHash:'snapshot',
    rawContent,
    autoContent:{'{{APP}}':'- updated','{{CAM}}':'- updated','{{WLAN}}':'- updated'},
  };
  const coverage = buildSourceCoverageCatalog(snapshot,{
    app:{parent:'PIM',label:'Application',templateKey:'APP'},
    camera:{parent:'PIM',label:'Camera Driver',templateKey:'CAM'},
    wlan:{parent:'Wireless Lan',label:'Driver',templateKey:'WLAN'},
  });
  const records = buildSourceRecords(snapshot,rawContent,coverage);
  const selection = {sections:records.sections.map(section=>({
    id:section.id,
    groups:[{theme:'stability',items:records.records
      .filter(record=>record.sectionId===section.id)
      .map(record=>({id:record.id,highlight:false}))}],
  }))};
  const rendered = renderSourceSelection(records,selection,{reportDepth:3});

  assert.match(rendered,/Application[\s\S]*목적: 재시작 후 유효한 스트림 상태/);
  assert.match(rendered,/Camera Driver[\s\S]*검증: 실기 4\/4 PASS/);
  assert.match(rendered,/Wireless Lan[\s\S]*CHANGELOG 1\.2\.3/);
  assert.deepEqual(depth3ThinGitIssues(records,{origin:'ai',selection},3),[]);
});

test('validation lines of commits, PRs and Notion notes stay in records and the report but not in the selection prompt', () => {
  const rawContent = [
    '#### 조현우',
    '- PIM',
    '  - Application',
    '    - 스트림 복구 상태 안정화',
    '  ↳ 목적: 재시작 후 유효한 스트림 상태만 복원한다',
    '  ↳ 변경: 검증: 표시가 없는 런타임 값을 거부한다',
    '  ↳ 검증: node --test 12/12 PASS',
    '    - 스트림 병합 순서 정리 (#7)',
    '  ↳ 검증: 실기 4/4 PASS',
    '    - [Notion] 스트림 지연 측정',
    '      ↳ 검증: 반복 측정 9/9 PASS',
    '',
  ].join('\n');
  const snapshot = {contentHash:'snapshot',rawContent,autoContent:{'{{APP}}':'- updated'}};
  const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  const records = buildSourceRecords(snapshot,rawContent,coverage);
  for (const result of ['12/12','4/4','9/9']) assert.match(JSON.stringify(records),new RegExp(result));
  const before = structuredClone(records);
  const prompt = buildSelectionPrompt(records,{env:{reportDepth:3}});

  assert.doesNotMatch(prompt,/(?:12\/12|4\/4|9\/9) PASS/);
  assert.match(prompt,/↳ 목적: 재시작 후 유효한 스트림 상태만 복원한다/);
  assert.match(prompt,/↳ 변경: 검증: 표시가 없는 런타임 값을 거부한다/);
  assert.deepEqual(records,before);
  assert.match(renderSourceSelection(records,buildFallbackSelection(records)),/↳ 검증: node --test 12\/12 PASS/);
});

test('an over-limit selection prompt drops change lines first, then every detail line, and keeps titles and conditions', t => {
  const warnings = [];
  t.mock.method(console,'warn',message => warnings.push(message));
  const rawContent = [
    '#### 조현우',
    '- PIM',
    '  - Application',
    '    - 저전력 모드에서만',
    '      외부 전원 연결 시에만 적용',
    '      - 스트림 복구 상태 안정화',
    '        ↳ 목적: 재시작 후 유효한 스트림 상태만 복원한다',
    '        ↳ 변경: 표시가 없는 런타임 값을 거부한다',
    '    - 스트림 병합 순서 정리',
    '      ↳ 변경: 먼저 시작한 스트림부터 병합한다',
    '',
  ].join('\n');
  const snapshot = {contentHash:'snapshot',rawContent,autoContent:{'{{APP}}':'- updated'}};
  const coverage = buildSourceCoverageCatalog(snapshot,{app:{parent:'PIM',label:'Application',templateKey:'APP'}});
  const records = buildSourceRecords(snapshot,rawContent,coverage);
  const before = structuredClone(records);
  const prompt = aiMaxInputChars => buildSelectionPrompt(records,{env:{reportDepth:3,aiMaxInputChars}});
  const full = prompt(undefined);
  assert.match(full,/↳ 목적: 재시작/);
  assert.match(full,/↳ 변경: 표시가 없는/);

  assert.equal(prompt(full.length),full);
  assert.deepEqual(warnings,[]);

  const withoutChanges = prompt(full.length-1);
  assert.doesNotMatch(withoutChanges,/↳ 변경:/);
  assert.match(withoutChanges,/↳ 목적: 재시작/);
  assert.equal(warnings.length,1);
  assert.match(warnings[0],new RegExp(`${full.length}.*${full.length-1}.*${withoutChanges.length}`));

  assert.equal(prompt(withoutChanges.length),withoutChanges);
  const shortest = prompt(withoutChanges.length-1);
  assert.doesNotMatch(shortest,/↳ /);
  for (const kept of ['저전력 모드에서만','외부 전원 연결 시에만 적용','스트림 복구 상태 안정화','스트림 병합 순서 정리']) {
    assert.ok(shortest.includes(kept),kept);
  }
  assert.equal(prompt(1),shortest);

  assert.deepEqual(records,before);
  assert.match(renderSourceSelection(records,buildFallbackSelection(records)),/↳ 변경: 표시가 없는 런타임 값을 거부한다/);
});

test('depth3 quality checks identify only selected short git-only records without detail', () => {
  const catalog = {
    sections:[{id:'C0001',path:['PIM','Camera Driver']}],
    records:[
      {id:'R0001',sectionId:'C0001',sourceLine:4,text:'짧은 카메라 수정',annotatedText:'짧은 카메라 수정',context:[],continuations:[]},
      {id:'R0002',sectionId:'C0001',sourceLine:5,text:'짧지만 body가 있는 수정',annotatedText:'짧지만 body가 있는 수정',context:[],continuations:[
        {text:'↳ 변경: 준비 상태를 먼저 검증한다',annotatedText:'↳ 변경: 준비 상태를 먼저 검증한다'},
      ]},
      {id:'R0003',sectionId:'C0001',sourceLine:7,text:'[Notion] 짧은 분석',annotatedText:'[Notion] 짧은 분석',context:[],continuations:[]},
      {id:'R0004',sectionId:'C0001',sourceLine:8,text:'선택되지 않은 짧은 수정',annotatedText:'선택되지 않은 짧은 수정',context:[],continuations:[]},
    ],
  };
  const evidence = {origin:'ai',selection:{sections:[{id:'C0001',groups:[{theme:'stability',items:[
    {id:'R0001',highlight:false},{id:'R0002',highlight:false},{id:'R0003',highlight:false},
  ]}]}]}};

  const issues = depth3ThinGitIssues(catalog,evidence,3);
  assert.deepEqual(issues.map(issue=>issue.id),['R0001']);
  assert.equal(issues[0].severity,'warning');
  assert.equal(issues[0].code,'source_selection_git_detail_thin');
  assert.deepEqual(depth3ThinGitIssues(catalog,evidence,2),[]);
});

test('fallback is bounded, deterministic, preserves all sections and labels the output', () => {
  const { records } = fixture();
  const selected = buildFallbackSelection(records);
  assert.equal(selected.sections.length, 2);
  assert.deepEqual(selected.sections[0].groups[0].items.map(i=>i.id), ['R0001','R0002']);
  const content = renderSourceSelection(records, selected, {fallback:true});
  assert.match(content, /원문 기반 대체 보고서/);
  assert.match(content, /- 원문 발췌/);
  assert.doesNotMatch(content, /- 구현·연동/);
  assert.match(content, /GLIBC 2.33 바이너리 차단/);
  assert.equal(content, renderSourceSelection(records, buildFallbackSelection(records), {fallback:true}));
});

test('selection prompt exposes full source meaning and restricts output to identifiers', () => {
  const { records } = fixture();
  const prompt = buildSelectionPrompt(records, {env:{reportDepth:3}});
  assert.match(prompt, /720p 모드에서만/);
  assert.match(prompt, /R0001/);
  assert.match(prompt, /JSON/);
  assert.match(prompt, /GLIBC 2.33/);
});

test('all five source lines behind the 2026-09-09 incident validate when selected with highlights', () => {
  const rawContent = [
    '#### 조현우', '- PIM', '  - Application',
    '    - feat(max9296): HD/FHD FPS 상한을 분리해 HD 60을 연다',
    '    - fix(build): GLIBC 2.33 바이너리 차단 및 부재 모듈 건너뛰기',
    '  - Camera Driver',
    '    - [Notion] 720p FPS 협상 상한을 30에서 60으로, 1080p는 30 유지',
    '    - [Notion] HD 1280x720@60 end-to-end 전달률 실측 — 59.3~59.6fps 달성 (4채널 동시)',
    '- Wireless Lan', '  - Application',
    '    - [Notion] ftpcmd 이관 완결 + wpa_supplicant 2.12 리베이스 (3저장소, 2026-09-03)', '',
  ].join('\n');
  const categories = {
    app:{parent:'PIM',label:'Application',templateKey:'APP'},
    camera:{parent:'PIM',label:'Camera Driver',templateKey:'CAMERA'},
    wlan:{parent:'Wireless Lan',label:'Application',templateKey:'WLAN'},
  };
  const snapshot = {contentHash:'snapshot',rawContent,autoContent:{'{{APP}}':'- updated','{{CAMERA}}':'- updated','{{WLAN}}':'- updated'}};
  const coverage = buildSourceCoverageCatalog(snapshot,categories);
  const catalog = buildFactCatalog(rawContent,[],{knownPaths:coverage.knownPaths});
  const source = annotateSourceCoverageReferences(annotateFactReferences(rawContent,catalog),coverage);
  const records = buildSourceRecords(snapshot,source,coverage);
  const selected = buildFallbackSelection(records);
  for (const section of selected.sections) for (const group of section.groups) for (const item of group.items) item.highlight=true;
  const rendered = expandFactReferences(renderSourceSelection(records,selected),catalog);
  const result = validateV2ReportContract(rawContent,rendered,catalog,coverage,{sectionHeader:'#### 조현우',knownPaths:coverage.knownPaths,repos:{}});
  assert.equal(records.records.length,5);
  assert.equal(result.validation.status,'PASS',JSON.stringify(result.validation.issues));
});

test('consecutive records sharing a context heading print that heading once', () => {
  const snapshot = {contentHash:'snapshot',autoContent:{'{{ETC}}':'- updated'},rawContent:[
    '#### 조현우','- ETC','  - Claude Code 설정','    - 첫 항목','    - 둘째 항목','',
  ].join('\n')};
  const coverage = buildSourceCoverageCatalog(snapshot,{etc:{parent:'ETC',label:null,templateKey:'ETC'}});
  const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
  const selected = parseSourceSelection(JSON.stringify({sections:[{id:'C0001',groups:[
    {theme:'stability',items:[{id:'R0001',highlight:false},{id:'R0002',highlight:false}]},
  ]}]}),records);
  const content = renderSourceSelection(records,selected);
  assert.equal((content.match(/- Claude Code 설정/g)||[]).length,1);
  assert.ok(content.includes('    - Claude Code 설정\n      - 첫 항목\n      - 둘째 항목'));
});

function crossGroupFixture() {
  const snapshot = {contentHash:'snapshot',autoContent:{'{{ETC}}':'- updated'},rawContent:[
    '#### 조현우','- ETC','  - Claude Code 설정',
    '    - 첫 항목','    - 둘째 항목','    - 셋째 항목','    - 넷째 항목','',
  ].join('\n')};
  const coverage = buildSourceCoverageCatalog(snapshot,{etc:{parent:'ETC',label:null,templateKey:'ETC'}});
  const records = buildSourceRecords(snapshot,snapshot.rawContent,coverage);
  // 한 group 은 항목 3개가 상한이라 같은 부모를 공유하는 4건은 반드시 쪼개진다.
  const selected = parseSourceSelection(JSON.stringify({sections:[{id:'C0001',groups:[
    {theme:'stability',items:[{id:'R0001',highlight:false},{id:'R0002',highlight:false},{id:'R0003',highlight:false}]},
    {theme:'implementation',items:[{id:'R0004',highlight:false}]},
  ]}]}),records);
  return {records,selected};
}

test('a context heading shared across group boundaries prints once under renderVersion 2', () => {
  const {records,selected} = crossGroupFixture();
  const content = renderSourceSelection(records,selected,{renderVersion:2,reportDepth:2});
  assert.equal((content.match(/- Claude Code 설정/g)||[]).length,1);
  assert.ok(content.includes('  - Claude Code 설정\n    - 첫 항목\n    - 둘째 항목\n    - 셋째 항목\n    - 넷째 항목'));
});

test('renderVersion 1 still repeats the context under each theme heading it prints', () => {
  const {records,selected} = crossGroupFixture();
  const content = renderSourceSelection(records,selected,{renderVersion:1,reportDepth:3});
  // theme 헤더가 사이에 들어가므로 그 아래 문맥은 다시 세워야 한다.
  assert.equal((content.match(/- Claude Code 설정/g)||[]).length,2);
});
