const { test, before } = require('node:test');
require('./helpers/console-to-stderr');
const assert = require('node:assert/strict');

const { hashObject } = require('../report-artifact');
const { buildFactCatalog } = require('../fact-catalog');
const { expandFactReferences } = require('../fact-references');
const { validateAnnotatedReport } = require('../fact-validator');
const { createFactContextProjection } = require('../fact-context-projection');
const { parseAnnotatedDraft } = require('../annotated-draft');
const { buildSourceCoverageCatalog, validateSourceCoverage } = require('../source-coverage');
const { bindSummaryProvenance } = require('../summary-provenance');
const {
  TEAM_SUMMARY_PROFILE, TEAM_SUMMARY_RENDER_VERSION, isTeamSummaryRenderVersion,
  buildTeamSummaryRecords, buildTeamSummaryPrompt,
  parseTeamSummarySelection, buildTeamSummaryFallbackSelection, renderTeamSummarySelection,
} = require('../team-summary-selection');

const CATEGORIES = {
  pim: { parent: 'PIM', label: null, templateKey: 'PIM' },
  wlan: { parent: 'Wireless Lan', label: null, templateKey: 'WLAN' },
  etc: { parent: 'ETC', label: null, templateKey: 'ETC' },
};
const CONFIG = {
  categories: CATEGORIES,
  env: { reportAudience: 'team', sectionHeader: '#### 조현우' },
  reportFilter: {
    teamReport: { guidance: '고객 영향과 제품 검증 결과를 우선한다.' },
    leaderHighlight: {
      enabled: true,
      maxLines: 2,
      guidance: '출시와 중대한 일정 위험만 강조한다.',
    },
  },
};

test('team summary previews recognize source markers followed by explanatory parentheses', () => {
  const record = {
    id: 'R0001',
    sectionId: 'C0001',
    projection: [{
      depth: 0,
      text: '시험 [[fact:V0149]](두 번), 채널 [[fact:Q0386]](초당 [[fact:Q0387]]장) 비교 [자료](https://example.invalid/report)',
    }],
    conflictingIds: [],
  };
  const records = {
    renderVersion: TEAM_SUMMARY_RENDER_VERSION,
    sections: [{ id: 'C0001', path: ['PIM'] }],
    records: [record],
  };
  const prompt = buildTeamSummaryPrompt(records, CONFIG);
  assert.match(prompt, /\[\[fact:V0149\]\]\(두 번\)/);
  assert.match(prompt, /\[\[fact:Q0386\]\]\(초당 \[\[fact:Q0387\]\]장\)/);
  assert.match(prompt, /비교 자료/);
  assert.doesNotMatch(prompt, /https:\/\/example\.invalid/);
  assert.match(record.projection[0].text, /\[\[fact:V0149\]\]/);
  record.projection[0].text = '[자료](잘못된 링크 경로)';
  assert.throws(() => buildTeamSummaryPrompt(records, CONFIG), /Reference preview is ambiguous/);
});

function fixtureRaw(extraPim = []) {
  return [
    '#### 조현우', '- PIM',
    '  - [Notion] 기존 보드 배포의 복원 잠금은 독립 검증 후에만 해제한다',
    '    ↳ 출처 요약: 일반 점유 만료 뒤에도 복원 책임을 유지해 검증 전 다음 실행을 막는다.',
    '  - [Notion] pim-check 기존 보드 고정 패키지 배포·복원 실행기 준비 완료',
    '    ↳ 출처 요약: 기존 보드 고정 패키지 배포·백업·실패 복원 실행기와 빌드서버 인계 준비 완료. 실제 중앙 활성화 및 보드 배포·E2E는 승인 대기.',
    '  - [Notion] 배포 검증 순서 정리',
    '    ↳ 출처 요약: 복원과 다음 실행의 경계를 검증 순서로 정리했다.',
    '  - [Notion] blank 뒤 승인 조건 보존',
    '    ↳ 출처 요약: 실행기 준비 완료.',
    '',
    '    ↳ 출처 요약: 실제 배포는 승인 대기.',
    '  - 조건: 실기 미실행',
    '    - [Notion] 시험 결과',
    '      ↳ 출처 요약: 테스트 PASS.',
    ...extraPim,
    '- Wireless Lan',
    '  - [Notion] ax AP 연결 실패는 AP 문제로 판정 — 현장 대책 AP 20 MHz, NXP 문의 보류',
    '    ↳ 출처 요약: AP 옆에서 대역폭만 바꾼 A-B-A 결과는 15/15→0/15→15/15였다.',
    '  - [Notion] ax AP 40/80 MHz + 배치 의존 연결 실패',
    '    ↳ 출처 요약: AP가 40/80 MHz면 특정 배치 단말이 연결 못 함, AP 20 MHz면 정상.',
    '  - [Notion] 현장 연결 판별 순서 정리',
    '    ↳ 출처 요약: 연결 단계와 배치 조건을 함께 확인하도록 판별 순서를 정리했다.',
    '  - [Notion] HD60 실측',
    '    ↳ 검증: 59.6fps, 4채널 조건 한정',
    '  - 저온 챔버 -20°C에서 시험',
    '    - [Notion] 저온 HD60 실측',
    '      ↳ 검증: 58.8fps, 4채널 조건 한정',
    '  - 임시 안테나 장착 상태',
    '    - [Notion] 장착 상태 실측',
    '      ↳ 검증: 57.2fps, 4채널 조건 한정',
    '  - LAN 변경 주의 문서화',
    '    ↳ 목적: 새 주소의 응답 시점을 현장에서 예측하기 위함.',
    '    ↳ 변경: 새 주소가 응답하기까지 수 초 걸릴 수 있다는 문장(보드 실측 2~9초)을 추가했다.',
    '  - 검증 FAIL 조건',
    '    - 새 주소 응답 시간(보드 실측 3~7초)',
    '  - 위험 측정 기록',
    '    ↳ 변경: 문서 기록; 검증 FAIL; 새 주소 응답 시간(보드 실측 5~8초).',
    '  - [Notion] 무선 시험 결과 공유',
    '    ↳ 출처 요약: 실패 조건과 정상 조건을 같은 표에서 대조했다.',
    '  - [Notion] 88W9098 Ed25519 제품명 CTS-WLAN 검증',
    '    ↳ 출처 요약: 40/80 MHz 조건과 15/15 비율을 제품 검증표에 보존했다.',
    '  - [Notion] 출하 저장 점검 #241',
    '    ↳ 출처 요약: 고객 전달 전 저장 상태를 확인했다.',
    '  - [Notion] 출하 저장 내부 경로 점검',
    '    ↳ 출처 요약: uuu emmc_all과 soc0/serial_number 경로를 확인했다.',
    '  - [Notion] 내부 작업 위치 점검',
    '    ↳ 출처 요약: /workspace/team/private 경로의 상태를 확인했다.',
    '  - [Notion] CONTEC 문의 초안 — 내부 검토용',
    '    ↳ 출처 요약: 경로·언어 미정, 발송 전 내부 메모·랩 정보 제거. Claude 문서(비공개)',
    '  - [Notion] 조사 공유 문서',
    '    ↳ 출처 요약: 남은 일. claude.ai 문서(비공개, 팀 공유 필요)',
    '  - [Notion] 비공개 키 보관 원칙',
    '    ↳ 출처 요약: 서명용 비공개 키는 승인된 담당자만 보관한다.',
    '- ETC',
    '  - [Notion] 운영 절차와 책임 경계 정리',
    '    ↳ 출처 요약: 승인 주체와 실행 주체를 구분해 운영 절차로 정리했다.',
    '  - [Notion] 자동화 변경 증거 안내',
    '    ↳ 출처 요약: 변경 이유와 실제 검증을 함께 남기도록 안내했다.',
    '  - [Notion] 고객 안내 초안',
    '    ↳ 출처 요약: 고객 전달 문안을 초안으로 작성해 검토 중이다.',
    '  - [Notion] 고객 안내 검토 중',
    '    ↳ 출처 요약: 고객 전달 문안은 현재 초안이다.',
    '  - [Notion] 과거 고객 안내 수정 완료',
    '    ↳ 출처 요약: 검토 중 발견한 오류를 수정 완료했다.',
    '  - [Notion] 주간 보고 복구 절차 정리',
    '    ↳ 출처 요약: 실패 산출물을 보존하고 새 실행으로 복구하도록 정리했다.',
    '  - CI/CD 자동화',
    '    - 릴리즈 버전 v1.89',
    '  - Redmine 보고 자동화',
    '    - 릴리즈 버전 v2.4',
    '  - 개인 자동화 스크립트',
    '    - 공통 자동화 워크플로를 v1.90로 맞춘다',
    '    ↳ 변경: `workflow.yml`의 태그를 v1.90로 갱신한다.',
    '  - 장치 관리',
    '    - 설치 실패',
    '      - 장치 패키지 릴리즈 v3.1', '',
  ].join('\n');
}

function compile(rawContent = fixtureRaw(), mutateCatalog, options, config = CONFIG) {
  const snapshot = { contentHash: hashObject(rawContent), rawContent, autoContent: {
    '{{PIM}}': '- populated', '{{WLAN}}': '- populated', '{{ETC}}': '- populated',
  } };
  const coverage = buildSourceCoverageCatalog(snapshot, CATEGORIES, { projectOnly: true });
  let facts = buildFactCatalog(rawContent, [], { knownPaths: coverage.knownPaths, teamReport: false });
  if (mutateCatalog) {
    facts = mutateCatalog(facts, rawContent);
    facts = { ...facts, catalogHash: hashObject({ schemaVersion: facts.schemaVersion, facts: facts.facts }) };
  }
  return { records: buildTeamSummaryRecords(snapshot, facts, coverage, config, options), facts, coverage };
}

function compileSource(rawContent, options, autoContent = {
  '{{PIM}}': '- populated', '{{WLAN}}': '- populated', '{{ETC}}': '- populated',
}) {
  const snapshot = { contentHash: hashObject(rawContent), rawContent, autoContent };
  const coverage = buildSourceCoverageCatalog(snapshot, CATEGORIES, { projectOnly: true });
  const facts = buildFactCatalog(rawContent, [], { knownPaths: coverage.knownPaths, teamReport: false });
  return buildTeamSummaryRecords(snapshot, facts, coverage, CONFIG, options);
}

const selectedIds = selection => selection.sections.flatMap(section =>
  section.groups.flatMap(group => group.items.map(item => item.id)));
const projectionText = record => record.projection.map(line => line.text).join('\n');

let compiled;
before(() => { compiled = compile().records; });

test('portable sealed fixture compiles immutable readable claims for all roots', () => {
  assert.equal(TEAM_SUMMARY_PROFILE, 'team_summary_v1');
  assert.equal(TEAM_SUMMARY_RENDER_VERSION, 7);
  assert.equal(isTeamSummaryRenderVersion(1), true);
  assert.equal(isTeamSummaryRenderVersion(2), true);
  assert.equal(isTeamSummaryRenderVersion(0), false);
  assert.equal(isTeamSummaryRenderVersion(3), true);
  assert.equal(isTeamSummaryRenderVersion(4), true);
  assert.equal(isTeamSummaryRenderVersion(5), true);
  assert.equal(isTeamSummaryRenderVersion(6), true);
  assert.equal(isTeamSummaryRenderVersion(7), true);
  assert.equal(isTeamSummaryRenderVersion(8), false);
  assert.equal(compiled.schemaVersion, 2);
  assert.equal(compiled.profile, TEAM_SUMMARY_PROFILE);
  assert.equal(compiled.renderVersion, TEAM_SUMMARY_RENDER_VERSION);
  assert.deepEqual(compiled.sections.map(section => section.path), [['PIM'], ['Wireless Lan'], ['ETC']]);
  assert.ok(compiled.records.some(record => record.meaningfulMeasurement));
  assert.ok(compiled.records.some(record => record.release));
  for (const section of compiled.sections) {
    assert.ok(compiled.records.some(record => record.sectionId === section.id), section.path.join('/'));
  }
});

test('render version 1 preserves the historical compiler bytes and gating', () => {
  const legacy = compile(fixtureRaw(), undefined, { renderVersion: 1 }).records;
  assert.equal(legacy.renderVersion, 1);
  assert.equal(legacy.recordsHash, '07aeeec7180db046ac4095bd5d75779b0ad14b7ecc014eb7fc98801cc2043152');
  const legacySelection = buildTeamSummaryFallbackSelection(legacy, CONFIG.reportFilter.leaderHighlight);
  assert.equal(hashObject(renderTeamSummarySelection(legacy, legacySelection, {
    renderVersion: 1, leaderHighlight: CONFIG.reportFilter.leaderHighlight, fallback: true,
  })), '99a25f863f405ecb43721534273fc341df3b60369870b7423952a0cf049a2d79');

  const sessionOnly = [
    '#### 조현우', '- PIM', '  - (변경 없음)',
    '- Wireless Lan', '  - (변경 없음)',
    '- ETC', '  - [CC] 정기 검토 실행. 이 블록의 커밋은 없음.', '',
  ].join('\n');
  assert.throws(() => compileSource(sessionOnly, { renderVersion: 1 }),
    { code: 'TEAM_SUMMARY_RECORDS_INVALID' });
});

test('render version 2 keeps a proven session-only root with an explicit empty selection', () => {
  const raw = [
    '#### 조현우',
    '- PIM',
    '  - [Notion] 보드 복구 결과 정리',
    '    ↳ 출처 요약: 보드 복구 결과를 팀에 공유했다.',
    '- Wireless Lan',
    '  - [Notion] 무선 연결 결과 정리',
    '    ↳ 출처 요약: 무선 연결 조건과 결과를 팀에 공유했다.',
    '- ETC',
    '  - [CC] task-observer 정기 리뷰 실행(09:30). 이 블록의 커밋은 없음.',
    '  - [CC] Wi-Fi 로거의 stat·radio 로그 정리와 devinfo 규칙 정비',
    '  - [CC] stat의 AP별 파일을 없애고 radio bcn·miss에 총개수를 씀.',
    '  - [CC] - `0409877` fix(logger): stat AP별 파일을 없앤다',
    '  - [CC] 현장 제품 릴리즈 v1.2.3으로 마무리',
    '',
    '*작성: Claude Code | 승인: hwjo*',
    '---',
    '',
  ].join('\n');
  const records = compileSource(raw);
  const empty = records.sections.find(section => section.path[0] === 'ETC');
  assert.equal(empty.noSupportedSources, true);
  assert.ok(!records.records.some(record => record.sectionId === empty.id));

  const selection = buildTeamSummaryFallbackSelection(records);
  assert.deepEqual(selection.sections.find(section => section.id === empty.id).groups, []);
  assert.deepEqual(parseTeamSummarySelection(JSON.stringify(selection), records), selection);
  const rendered = renderTeamSummarySelection(records, selection);
  assert.match(rendered, /- ETC \[\[source:C0003\]\]\n  - 팀 주간보고에 포함할 항목 없음/);

  const invalid = structuredClone(selection);
  invalid.sections.find(section => section.id !== empty.id).groups = [];
  assert.throws(() => parseTeamSummarySelection(JSON.stringify(invalid), records),
    { code: 'TEAM_SUMMARY_SELECTION_INVALID' });
});

test('only structurally proven blank or explicit-empty roots may omit records', () => {
  const useful = root => [
    `- ${root}`,
    `  - [Notion] ${root} 결과 정리`,
    '    ↳ 출처 요약: 확인한 결과를 팀에 공유했다.',
  ];
  for (const emptyBlock of [
    ['- ETC'],
    ['- ETC', '  - (변경 없음)'],
  ]) {
    const records = compileSource([
      '#### 조현우', ...useful('PIM'), ...useful('Wireless Lan'), ...emptyBlock, '',
    ].join('\n'));
    assert.equal(records.sections.find(section => section.path[0] === 'ETC').noSupportedSources, true);
  }

  for (const ambiguousBlock of [
    ['- ETC', '  - [CC] 세션 기록', '    - 중첩된 원문'],
    ['- ETC', '  - [CC] 세션 기록', '*작성: 내부 구분선*', '---', '  - [Notion] `git status` 실행...'],
    ['- ETC', '  - 수정', '  - (변경 없음)'],
    ['- ETC', '  - 지원되지 않은 Git 제목'],
    ['- ETC', '  - [Notion] `git status` 실행...'],
    ['- ETC', '  - 검증 FAIL 조건', '    - 응답 시간 3~7초 측정'],
  ]) {
    assert.throws(() => compileSource([
      '#### 조현우', ...useful('PIM'), ...useful('Wireless Lan'), ...ambiguousBlock, '',
    ].join('\n')), { code: 'TEAM_SUMMARY_RECORDS_INVALID' });
  }
});

test('render version 2 keeps every project when all roots are proven empty', () => {
  for (const input of [
    ['- PIM', '  - [CC] 영상 회고', '- Wireless Lan', '  - [CC] 무선 회고', '- ETC', '  - [CC] 운영 회고'],
    ['- PIM', '  - (변경 없음)', '- Wireless Lan', '  - (변경 없음)', '- ETC'],
  ]) {
    const records = compileSource(['#### 조현우', ...input, ''].join('\n'));
    assert.deepEqual(records.records, []);
    assert.ok(records.sections.every(section => section.noSupportedSources));

    const selection = buildTeamSummaryFallbackSelection(records);
    assert.deepEqual(selection.sections, [
      { id: 'C0001', groups: [] },
      { id: 'C0002', groups: [] },
      { id: 'C0003', groups: [] },
    ]);
    assert.equal(renderTeamSummarySelection(records, selection), [
      '#### 조현우', '',
      '- PIM [[source:C0001]]', '  - 팀 주간보고에 포함할 항목 없음',
      '- Wireless Lan [[source:C0002]]', '  - 팀 주간보고에 포함할 항목 없음',
      '- ETC [[source:C0003]]', '  - 팀 주간보고에 포함할 항목 없음', '',
    ].join('\n'));
  }
});

test('an empty session-only root stops at the next canonical root even without its coverage entry', () => {
  const raw = [
    '#### 조현우',
    '- PIM',
    '  - [CC] PIM 세션 기록만 존재',
    '- Wireless Lan',
    '  - (변경 없음)',
    '- ETC',
    '  - [Notion] 운영 결과 정리',
    '    ↳ 출처 요약: 운영 결과를 팀에 공유했다.',
    '',
  ].join('\n');
  const records = compileSource(raw, undefined, {
    '{{PIM}}': '- populated', '{{WLAN}}': '', '{{ETC}}': '- populated',
  });
  assert.deepEqual(records.sections.map(section => section.path), [['PIM'], ['ETC']]);
  assert.equal(records.sections[0].noSupportedSources, true);
  assert.equal(records.sections[1].noSupportedSources, undefined);
});

test('a repeated project heading cannot conceal a rejected source', () => {
  const session = ['#### 조현우', '- PIM', '  - [CC] PIM 세션 기록만 존재'];
  const rejected = ['- PIM', '  - [Notion] `git status` 실행...'];
  const wlan = ['- Wireless Lan', '  - [Notion] 무선 연결 결과 정리'];
  const etc = ['- ETC', '  - [Notion] 운영 결과 정리'];
  for (const middle of [[...rejected, ...wlan], [...wlan, ...rejected]]) {
    const raw = [...session, ...middle, ...etc, ''].join('\n');
    assert.throws(() => compileSource(raw), { code: 'TEAM_SUMMARY_RECORDS_INVALID' });
  }

  const valid = ['- PIM', '  - [Notion] 보드 복구 결과 정리'];
  const records = compileSource([...session, ...wlan, ...valid, ...etc, ''].join('\n'));
  const pim = records.sections.find(section => section.path[0] === 'PIM');
  assert.equal(pim.noSupportedSources, undefined);
  assert.ok(records.records.some(record => record.sectionId === pim.id
    && record.sourceSpans.some(span => span.raw === '보드 복구 결과 정리')));
});

test('render version 2 neutralizes only the from-first instruction ending', () => {
  const raw = [
    '#### 조현우',
    '- PIM',
    '  - [Notion] 장애 기록부터 확인한다',
    '    ↳ 출처 요약: 복구 결과를 확인했다.',
    '- Wireless Lan',
    '  - [Notion] 무선 결과 정리',
    '    ↳ 출처 요약: 연결 결과를 확인했다.',
    '- ETC',
    '  - [Notion] 운영 결과 정리',
    '    ↳ 출처 요약: 운영 결과를 확인했다.',
    '',
  ].join('\n');
  const current = compileSource(raw, { renderVersion: 2 });
  const legacy = compileSource(raw, { renderVersion: 1 });
  const currentText = current.records.map(projectionText).join('\n');
  const legacyText = legacy.records.map(projectionText).join('\n');
  assert.match(currentText, /장애 기록부터 확인하는 순서 \[\[source:N0001\]\]/);
  assert.match(currentText, /복구 결과를 확인했음\./);
  assert.doesNotMatch(currentText, /장애 기록부터 확인함/);
  assert.match(legacyText, /장애 기록부터 확인함 \[\[source:N0001\]\]/);

  const selection = buildTeamSummaryFallbackSelection(current);
  assert.throws(() => renderTeamSummarySelection(current, selection, { renderVersion: 1 }),
    { code: 'TEAM_SUMMARY_RECORDS_INVALID' });
  assert.match(renderTeamSummarySelection(current, selection, { renderVersion: 2 }),
    /장애 기록부터 확인하는 순서/);
});

test('legacy Notion rows bind every owned child qualifier without sourceDetails', () => {
  const approval = compiled.records.find(record => projectionText(record).includes('pim-check'));
  assert.ok(approval);
  const raw = approval.sourceSpans.map(span => span.raw).join('\n');
  assert.match(raw, /배포·백업·실패 복원 실행기와 빌드서버 인계 준비 완료/);
  assert.match(raw, /실제 중앙 활성화 및 보드 배포·E2E는 승인 대기/);
  assert.equal(approval.projection.length, 3);
});

test('blank lines cannot detach a later approval qualifier from its Notion owner', () => {
  const record = compiled.records.find(candidate => candidate.sourceSpans
    .some(span => span.raw.includes('blank 뒤 승인 조건 보존')));
  assert.ok(record);
  const raw = record.sourceSpans.map(span => span.raw).join('\n');
  assert.match(raw, /실행기 준비 완료/);
  assert.match(raw, /실제 배포는 승인 대기/);
});

test('condition and verdict-bearing Notion ancestors cause conservative bundle exclusion', () => {
  assert.ok(!compiled.records.some(record => record.sourceSpans
    .some(span => span.raw === '시험 결과' || span.raw.includes('테스트 PASS'))));
});

test('every nonstructural Notion ancestor excludes the bundle instead of dropping its context', () => {
  const text = compiled.records.map(record => record.sourceSpans.map(span => span.raw).join('\n')).join('\n');
  assert.doesNotMatch(text, /저온 HD60 실측|58\.8fps|저온 챔버 -20°C/);
  assert.doesNotMatch(text, /장착 상태 실측|57\.2fps|임시 안테나 장착 상태/);
});

test('Git bundles cannot drop an unrecognized ancestor condition', () => {
  for (const condition of ['조건: AP 옆에서만', '저온 챔버 -20°C에서 시험', '임시 안테나 장착 상태']) {
    const { records } = compile(fixtureRaw([
      `  - ${condition}`,
      '    - 특정 환경의 응답 측정 기록',
      '      ↳ 목적: 연결 응답 확인',
      '      ↳ 변경: 응답 시간 11~13초 실측',
    ]));
    assert.ok(!records.records.some(record => record.sourceSpans.some(span => /11~13초/.test(span.raw))), condition);
  }
});

test('Git work under collector type headings and repo display names reaches the summary', () => {
  const rawContent = [
    '#### 조현우', '- PIM',
    '  - 수정',
    '    - 연결 재시도 간격을 늘린다',
    '      ↳ 목적: 끊김 뒤 재연결 실패를 줄인다.',
    '      ↳ 변경: `net/retry.c`의 대기 상수를 바꾼다.',
    '      ↳ 검증: 회귀 시험 통과.',
    '    - 응답 시간을 11~13초로 줄인다',
    '      ↳ 목적: 연결 응답을 빠르게 한다.',
    '      ↳ 변경: `net/wait.c`의 타이머를 바꾼다.',
    '      ↳ 검증: 단위 시험 통과.',
    '    - 자동 재시도를 켠다',
    '      ↳ 목적: 재연결을 빠르게 한다.',
    '      ↳ 변경: `net/auto.c`의 기본값을 바꾼다.',
    '      ↳ 검증: 실기기 검증은 보류.',
    '    - 수신 버퍼를 늘린다',
    '      ↳ 목적: 끊김을 줄인다.',
    '      ↳ 변경: `net/rx.c`의 버퍼를 바꾼다.',
    '      ↳ 검증: 실기기 시험 FAIL.',
    '    - 송신 큐를 정리한다',
    '      ↳ 목적: 지연을 줄인다.',
    '      ↳ 변경: `net/tx.c`의 큐를 바꾼다.',
    '      ↳ 검증: 현장 적용은 검토 중.',
    '    - 연결 안정성을 개선한다',
    '      ↳ 목적: 끊김을 줄인다.',
    '      ↳ 변경: `net/link.c`의 재시도를 바꾼다.',
    '      ↳ 검증: 실기기 시험 실패.',
    '    - 링크 감시를 추가한다',
    '      ↳ 목적: 끊김을 빨리 찾는다.',
    '      ↳ 변경: `net/watch.c`에 감시를 넣는다.',
    '      ↳ 검증: board test failed.',
    '    - 재연결 로그를 남긴다',
    '      ↳ 목적: 끊김 원인을 추적한다.',
    '      ↳ 변경: `net/log.c`에 로그를 넣는다.',
    '      ↳ 검증: `node --test`: 3개 통과, 실패·취소·skip 모두 0개.',
    '    - 재연결 대기를 줄인다',
    '      ↳ 목적: 복구를 빠르게 한다.',
    '      ↳ 변경: `net/wait.c`의 대기를 줄인다.',
    '      ↳ 검증: 새 시험 통과. 수정 전 소스에 새 시험만 적용하면 2개 실패.',
    '- Wireless Lan',
    '  - 구현',
    '    - 무선 상태 점검 명령을 추가한다',
    '      ↳ 목적: 현장 점검 시간을 줄인다.',
    '      ↳ 변경: 점검 명령을 추가한다.',
    '- ETC',
    '  - [Notion] 운영 절차와 책임 경계 정리',
    '    ↳ 출처 요약: 승인 주체와 실행 주체를 구분해 운영 절차로 정리했다.',
    '  - Redmine 주간 보고 자동화',
    '    - 팀 요약 후보 기준을 고친다',
    '      ↳ 목적: 개발 작업이 요약에서 빠지지 않게 한다.',
    '      ↳ 변경: 구조 제목을 후보 기준에 넣는다.',
    '',
  ].join('\n');
  const snapshot = { contentHash: hashObject(rawContent), rawContent, autoContent: {
    '{{PIM}}': '- populated', '{{WLAN}}': '- populated', '{{ETC}}': '- populated',
  } };
  const coverage = buildSourceCoverageCatalog(snapshot, CATEGORIES, { projectOnly: true });
  const facts = buildFactCatalog(rawContent, [], { knownPaths: coverage.knownPaths, teamReport: false });
  const recordText = repos => buildTeamSummaryRecords(snapshot, facts, coverage, { ...CONFIG, repos })
    .records.map(record => record.sourceSpans.map(span => span.raw).join('\n')).join('\n');
  const text = recordText({ redmine: { displayName: 'Redmine 주간 보고 자동화' } });
  // A technical change list leaves the fact-free title as the claim.
  assert.match(text, /연결 재시도 간격을 늘린다/);
  assert.doesNotMatch(text, /net\/retry\.c/);
  // A title that owns a measurement is never offered without its bundle.
  assert.doesNotMatch(text, /11~13초/);
  // A title never drops an open, unready, or verdict status carried by its bundle.
  assert.doesNotMatch(text, /자동 재시도를 켠다/);
  assert.doesNotMatch(text, /수신 버퍼를 늘린다/);
  assert.doesNotMatch(text, /송신 큐를 정리한다/);
  // Current passes can be accompanied by zero counts or a before-change comparison.
  assert.doesNotMatch(text, /연결 안정성을 개선한다/);
  assert.doesNotMatch(text, /링크 감시를 추가한다/);
  assert.match(text, /재연결 로그를 남긴다/);
  assert.match(text, /재연결 대기를 줄인다/);
  assert.match(text, /무선 상태 점검 명령을 추가한다/);
  // A readable bundle is offered whole; its title is not offered alone beside it.
  const records = buildTeamSummaryRecords(snapshot, facts, coverage,
    { ...CONFIG, repos: { redmine: { displayName: 'Redmine 주간 보고 자동화' } } }).records;
  const wireless = records.filter(record => record.sourceSpans[0].raw === '무선 상태 점검 명령을 추가한다');
  assert.equal(wireless.length, 1);
  assert.ok(wireless[0].sourceSpans.length > 1);
  assert.match(text, /팀 요약 후보 기준을 고친다/);
  assert.doesNotMatch(recordText({ redmine: {} }), /팀 요약 후보 기준을 고친다/);
});

test('release claims from Notion items do not render the Notion prefix or source-summary label', () => {
  const rawContent = ['#### 조현우', '- PIM',
    '  - [Notion] pim-package 1.0.0.0~1.0.0.2 릴리스 — 기본 해상도 복원·최종 경로 정체 감시',
    '    ↳ 출처 요약: 0.6.3.3 대비 릴리스를 1.0.0.2 로 마무리하고 내부 릴리스 노트를 작성 (2026-11-13~15)',
    '- Wireless Lan', '  - [Notion] 현장 연결 판별 순서 정리',
    '    ↳ 출처 요약: 연결 단계와 배치 조건을 함께 확인하도록 판별 순서를 정리했다.',
    '- ETC', '  - [Notion] 운영 절차와 책임 경계 정리',
    '    ↳ 출처 요약: 승인 주체와 실행 주체를 구분해 운영 절차로 정리했다.', '',
  ].join('\n');
  const { records } = compile(rawContent);
  const releases = records.records.filter(record => record.release);
  assert.ok(releases.some(record => /대비 릴리스를/.test(projectionText(record))));
  for (const record of releases) {
    assert.doesNotMatch(projectionText(record), /^(?:↳\s*출처 요약\s*:|\[Notion\])/, record.id);
  }
});

test('selected release excerpts retain their Notion source exactly once', () => {
  const title = '패키지 릴리스 기록';
  const excerpts = [
    '0.6.3.3 대비 릴리스를 1.0.0.2 로 마무리하고 내부 릴리스 노트를 작성 (2026-11-13~15)',
    '2.0.0.0 대비 릴리스를 2.0.0.1 로 마무리하고 내부 릴리스 노트를 작성 (2026-11-16~17)',
  ];
  const notion = { title, items: [title], summary: excerpts.join('\n') };
  const parentText = `  - [Notion] ${title}`;
  const block = [parentText, ...excerpts.map(text => `    ↳ 출처 요약: ${text}`)].join('\n');
  const rawContent = ['#### 조현우', '- PIM', block, ''].join('\n');
  const autoContent = { '{{PIM}}': block };
  const snapshot = { rawContent, autoContent, contentHash: hashObject(rawContent),
    sources: { notion: { data: [notion] } } };
  const sourceDetails = bindSummaryProvenance(autoContent, rawContent, [{
    templateKey: '{{PIM}}', kind: 'notion_summary', sourceIndex: 0, itemLineIndex: 0,
    parentLine: 1, startLine: 2, endLine: 3, parentText, sourceHash: hashObject(notion),
  }]);
  const coverage = buildSourceCoverageCatalog(snapshot, CATEGORIES, { projectOnly: true });
  const facts = buildFactCatalog(rawContent, [], { knownPaths: coverage.knownPaths });

  for (const input of [snapshot, { ...snapshot, sourceDetails }]) {
    const records = buildTeamSummaryRecords(input, facts, coverage, CONFIG);
    const selected = excerpts.map(text => records.records.find(record => record.release
      && record.sourceSpans.length === 1 && record.sourceSpans[0].raw === text));
    assert.ok(selected.every(Boolean));
    assert.deepEqual(selected.map(record => record.sourceIds), [['N0001'], ['N0001']]);
    const selection = { sections: [{ id: 'C0001', groups: [{ theme: 'delivery',
      items: selected.map(record => ({ id: record.id, highlight: false })),
    }] }] };
    const rendered = renderTeamSummarySelection(records, selection);
    assert.doesNotMatch(rendered, /\[Notion\]|↳\s*출처 요약\s*:/);
    assert.equal(rendered.match(/\[\[source:N0001\]\]/g)?.length, 1);
    assert.deepEqual(validateSourceCoverage(rendered, coverage).issues, []);
  }

  for (const [input, options] of [
    [{ ...snapshot, sourceDetails }, { renderVersion: 1 }],
    [{ ...snapshot, sourceDetails: { ...sourceDetails, spans: [] } }, undefined],
  ]) {
    const records = buildTeamSummaryRecords(input, facts, coverage, CONFIG, options);
    const standalone = records.records.filter(record => record.release
      && record.sourceSpans.length === 1 && excerpts.includes(record.sourceSpans[0].raw));
    assert.ok(standalone.length >= 2);
    assert.ok(standalone.every(record => record.sourceIds.length === 0));
  }
});

test('measurement selection retains later owner qualifiers across blank lines and child bullets', () => {
  for (const [index, later] of [
    ['      ↳ 검증: AP 옆에서만 유효'],
    ['', '      ↳ 검증: 저온 챔버에서 측정한 결과'],
    ['      - 임시 안테나 장착 상태'],
    ['      현장 장비의 전원만 사용한 결과'],
  ].entries()) {
    const { records } = compile(fixtureRaw([
      '  - 후행 조건이 있는 응답 측정',
      '    ↳ 목적: 연결 응답 확인',
      '    ↳ 변경: 응답 시간 11~13초 실측',
      ...later,
    ]));
    const measured = records.records.filter(record => record.sourceSpans.some(span => /11~13초/.test(span.raw)));
    if (index < 2) assert.ok(measured.length > 0, 'the complete readable bundle remains eligible');
    for (const record of measured) {
      assert.ok(record.sourceSpans.some(span => later.some(line => line.trim() && span.raw.includes(line.replace(/^\s*(?:↳ 검증:|-)\s*/, '').trim()))));
    }
  }
});

test('unverified hold excludes its whole bundle while independent AP conditions remain exact', () => {
  const text = compiled.records.map(projectionText).join('\n');
  assert.doesNotMatch(text, /NXP 문의 보류|15\/15→0\/15→15\/15/);
  const independent = compiled.records.find(record => record.sourceSpans.some(span => span.raw.includes('AP가 40/80 MHz면')));
  assert.ok(independent);
  const raw = independent.sourceSpans.map(span => span.raw).join('\n');
  assert.match(raw, /AP가 40\/80 MHz면 특정 배치 단말이 연결 못 함/);
  assert.match(raw, /AP 20 MHz면 정상/);
});

test('readability keeps product models, algorithms, and physical ratios but excludes internal identifiers', () => {
  const records = compiled.records.map(record => ({
    raw: record.sourceSpans.map(span => span.raw).join('\n'),
    text: projectionText(record),
  }));
  const positive = records.find(record => record.raw.includes('88W9098 Ed25519 제품명 CTS-WLAN'));
  assert.ok(positive);
  assert.match(positive.raw, /40\/80 MHz 조건과 15\/15 비율/);
  const all = records.map(record => `${record.raw}\n${record.text}`).join('\n');
  assert.doesNotMatch(all, /#241|emmc_all|serial_number|\/workspace\/team\/private/);
});

test('draft-only and unverified sharing notes are excluded without banning legitimate private-key facts', () => {
  const raw = compiled.records.flatMap(record => record.sourceSpans.map(span => span.raw)).join('\n');
  assert.doesNotMatch(raw, /내부 검토용|경로·언어 미정|남은 일|팀 공유 필요|Claude 문서|claude\.ai 문서/);
  assert.match(raw, /비공개 키 보관 원칙/);
  assert.match(raw, /서명용 비공개 키는 승인된 담당자만 보관/);
  assert.doesNotMatch(raw, /고객 안내 초안|고객 전달 문안을 초안으로 작성해 검토 중|고객 안내 검토 중|고객 전달 문안은 현재 초안/);
  assert.match(raw, /과거 고객 안내 수정 완료/);
  assert.match(raw, /검토 중 발견한 오류를 수정 완료/);
  const fallback = renderTeamSummarySelection(compiled, buildTeamSummaryFallbackSelection(compiled), { fallback: true });
  assert.doesNotMatch(fallback, /고객 안내 초안|고객 안내 검토 중|현재 초안/);
});

test('complete measurement bundle keeps its exact target, range, and unit', () => {
  const record = compiled.records.find(candidate => candidate.meaningfulMeasurement
    && candidate.sourceSpans.some(span => span.raw.includes('보드 실측 2~9초')));
  assert.ok(record);
  assert.match(record.sourceSpans.map(span => span.raw).join('\n'), /새 주소가 응답하기까지 수 초 걸릴 수 있다는 문장\(보드 실측 2~9초\)/);
});

test('measurement under a FAIL parent is not eligible as a standalone claim', () => {
  assert.ok(!compiled.records.some(record => record.meaningfulMeasurement
    && record.sourceSpans.some(span => span.raw.includes('보드 실측 3~7초'))));
  const unsafe = compiled.records.filter(record => record.meaningfulMeasurement
    && record.sourceSpans.some(span => span.raw.includes('보드 실측 5~8초')));
  assert.deepEqual(unsafe, []);
});

test('full Notion measurement bundle satisfies the quota with all conditions attached', () => {
  const record = compiled.records.find(candidate => candidate.sourceSpans.some(span => span.raw.includes('HD60 실측')));
  assert.ok(record?.meaningfulMeasurement);
  const raw = record.sourceSpans.map(span => span.raw).join('\n');
  assert.match(raw, /59\.6fps, 4채널 조건 한정/);
});

test('neutral release records retain distinct source-bound component context', () => {
  const releases = compiled.records.filter(record => record.release);
  const ci = releases.find(record => record.sourceSpans.some(span => span.raw === 'v1.89'));
  const report = releases.find(record => record.sourceSpans.some(span => span.raw === 'v2.4'));
  assert.match(projectionText(ci), /CI\/CD 자동화 릴리즈 정보/);
  assert.match(projectionText(report), /Redmine 보고 자동화 릴리즈 정보/);
  assert.ok(ci.sourceSpans.some(span => span.raw === 'CI/CD 자동화'));
  assert.ok(report.sourceSpans.some(span => span.raw === 'Redmine 보고 자동화'));
  assert.ok(!ci.conflictingIds.includes(report.id));
});

test('self-contained version clause keeps the workflow target instead of relabeling the receiving repo', () => {
  const records = compiled.records.filter(candidate => candidate.release
    && candidate.sourceSpans.some(span => span.raw.includes('v1.90')));
  assert.ok(records.length > 0);
  assert.ok(records.some(record => /공통 자동화 워크플로를 .*로 맞춘다/.test(projectionText(record))));
  assert.ok(records.every(record => !/개인 자동화 스크립트 릴리즈 정보/.test(projectionText(record))));
});

test('release below a failed installation ancestor remains neutral and uses clean component scope', () => {
  const record = compiled.records.find(candidate => candidate.release
    && candidate.sourceSpans.some(span => span.raw === 'v3.1'));
  assert.ok(record);
  assert.match(projectionText(record), /장치 관리 릴리즈 정보/);
  assert.doesNotMatch(projectionText(record), /설치|실패|완료|배포/);
  assert.ok(record.sourceSpans.some(span => span.raw === '장치 관리'));
});

function releaseFixtureRaw() {
  return [
    '#### 조현우',
    '- PIM',
    '  - 기타',
    '    - 모니터 데몬의 짧은 프로세스를 없애고 app 2.0.0.3 로 올린다',
    '  ↳ 목적: 개발 보드 CPU가 7.3~7.9%에서 6.2%로 줄었다.',
    '  ↳ 변경: 모니터 데몬의 파일 읽기를 셸 내장 명령으로 바꾼다.',
    '  ↳ 검증: node --test: 1/1 PASS.',
    '    - 점검 루프를 정리하고 2.0.0.2 로 올린다',
    '  ↳ 목적: 이전 패키지의 점검 루프를 정리한다.',
    '  ↳ 변경: 점검 명령의 분기를 줄인다.',
    '  ↳ 검증: node --test: 1/1 PASS.',
    '  - [Notion] 모니터 데몬 점검 결과',
    '    ↳ 출처 요약: 모니터 데몬의 동작을 개발 보드에서 확인했다.',
    '  - [Notion] pkg-b 1.1.0 ~ 1.1.4 릴리스',
    '    ↳ 출처 요약: 같은 패키지의 릴리스 범위를 정리했다.',
    '- Wireless Lan',
    '  - Application',
    '    - release: pkg-a 를 2.0.2 로 올린다',
    '  ↳ 목적: 항목 목록 전체 교체를 포함한 수정 묶음을 릴리스한다.',
    '  ↳ 변경: 패키지 버전과 변경 이력을 갱신한다.',
    '  ↳ 검증: node --test: 1/1 PASS.',
    '    - release: pkg-a 를 2.0.1 로 올린다',
    '  ↳ 목적: 이전 수정 묶음을 패키지로 릴리스한다.',
    '  ↳ 변경: 패키지 버전과 변경 이력을 갱신한다.',
    '  ↳ 검증: node --test: 1/1 PASS.',
    '    - release: pkg-a 2.0.0 장비 설치 완료',
    '  - [Notion] SetListX가 받은 목록으로 항목 목록 전체를 교체한다',
    '    ↳ 출처 요약: 이전 목록에 병합하지 않고 요청 목록으로 교체한다.',
    '  - [Notion] pkg-a 2.0.1 고객 전달 완료',
    '    ↳ 출처 요약: 검증된 기존 패키지를 고객에게 전달했다.',
    '  - [Notion] 무선 패키지 점검 결과',
    '    ↳ 출처 요약: 무선 패키지의 변경을 개발 보드에서 확인했다.',
    '- ETC',
    '  - release version 9.9.9 로 올린다',
    '  - [Notion] 주간 보고 점검',
    '    ↳ 출처 요약: 다음 실행 전에 선택 결과를 점검했다.',
    '',
  ].join('\n');
}

test('current release selection rejects decimal measurements and upgrades only the same package stage', () => {
  const raw = releaseFixtureRaw();
  const records = compileSource(raw, { renderVersion: TEAM_SUMMARY_RENDER_VERSION });
  const releaseFor = version => records.records.find(record => record.release
    && record.sourceSpans.some(span => span.raw.includes(version)));
  const latestPim = records.records.find(record => record.release
    && record.sourceSpans.some(span => span.raw.includes('app 2.0.0.3')));
  const latestWlan = releaseFor('2.0.2');
  const staleWlan = releaseFor('2.0.1');
  const ipReplacement = records.records.find(record => record.sourceSpans
    .some(span => span.raw.includes('항목 목록 전체를 교체')));
  const customerDelivery = records.records.find(record => record.sourceSpans
    .some(span => span.raw.includes('고객에게 전달')));
  const genericVersion = releaseFor('9.9.9');
  const deviceInstall = records.records.find(record => record.releaseStage === 'device_install');
  const rangeEndpoint = records.records.find(record => /package:pkg-b$/.test(record.releaseKey || '')
    && record.releaseVersion?.join('.') === '1.1.4');

  assert.ok(latestPim);
  assert.ok(latestWlan);
  assert.ok(staleWlan);
  assert.ok(ipReplacement);
  assert.ok(customerDelivery);
  assert.ok(genericVersion);
  assert.ok(deviceInstall);
  assert.ok(rangeEndpoint);
  assert.match(latestPim.releaseKey, /package:app$/);
  assert.equal(releaseFor('2.0.0.2').releaseKey, undefined);
  assert.equal(genericVersion.releaseKey, undefined);
  assert.match(latestWlan.releaseKey, /package:pkg-a$/);
  assert.ok(!records.records.some(record => record.release
    && record.sourceSpans.some(span => span.raw === '5.0')));

  const selected = parseTeamSummarySelection(JSON.stringify({ sections: records.sections.map(section => ({
    id: section.id,
    groups: [{
      theme: 'delivery',
      items: (section.id === latestPim.sectionId
        ? [latestPim]
        : section.id === latestWlan.sectionId
          ? [staleWlan, ipReplacement, customerDelivery]
          : [records.records.find(record => record.sectionId === section.id)])
        .map(record => ({ id: record.id, highlight: false })),
    }],
  })) }), records, CONFIG.reportFilter.leaderHighlight);
  const ids = new Set(selectedIds(selected));
  assert.ok(ids.has(latestWlan.id));
  assert.ok(!ids.has(staleWlan.id));
  assert.ok(ids.has(ipReplacement.id));
  assert.ok(ids.has(customerDelivery.id));

  const fallbackIds = new Set(selectedIds(buildTeamSummaryFallbackSelection(records)));
  assert.ok(fallbackIds.has(latestPim.id));
  assert.ok(fallbackIds.has(latestWlan.id));

  const withoutWlanRelease = { sections: records.sections.map(section => ({
    id: section.id,
    groups: [{ theme: 'delivery', items: [{
      id: (section.id === latestPim.sectionId
        ? latestPim
        : section.id === latestWlan.sectionId
          ? ipReplacement
          : records.records.find(record => record.sectionId === section.id)).id,
      highlight: false,
    }] }],
  })) };
  const repaired = parseTeamSummarySelection(JSON.stringify(withoutWlanRelease), records);
  const repairedIds = new Set(selectedIds(repaired));
  assert.ok(repairedIds.has(latestPim.id));
  assert.ok(repairedIds.has(latestWlan.id));
  assert.ok(repairedIds.has(ipReplacement.id));
  assert.match(buildTeamSummaryPrompt(records, CONFIG),
    /PIM, Wireless Lan root는 release=true 레코드를 각각 최소 하나 포함한다/);
});

function releaseLabelFixtureRaw() {
  return [
    '#### 조현우',
    '- PIM',
    '  - 기타',
    '    - 화면 설정과 3.0.0.5 파일을 넣는다',
    '  ↳ 목적: 바깥에서 고친 부분을 옮긴다.',
    '  ↳ 변경: `conf/parts.txt`: 들어가는 webpart를 4.4.4로 올린다.',
    '    - 3.0.0.5 — 색 표와 눈금 파일을 싣는다',
    '  ↳ 목적: 앞 판은 3.0.0.4 이고 이번 판을 3.0.0.5 로 올린다.',
    '  ↳ 변경: 버전 파일에 `Version: 3.0.0.5`를 적는다.',
    '  - 수정',
    '    - 실패 기록을 남기는 빌드 도구를 v7.7로 갱신한다',
    '  ↳ 목적: 저장소의 기준을 맞춘다.',
    '  ↳ 변경: 빌드 도구를 v7.7로 갱신한다.',
    '  - [Notion] 촬영 순서 점검',
    '    ↳ 출처 요약: 촬영 순서를 정리했다.',
    '- Wireless Lan',
    '  - 구현',
    '    - 기타',
    '      - release: pkg-a 를 2.0.2 로 올린다 (#61)',
    '  ↳ 목적: pkg-a 를 2.0.2 로 올린다. 이전 판 뒤의 변경을 묶는다.',
    '  ↳ 변경: 패키지 버전과 변경 이력을 갱신한다.',
    '  - [Notion] 무선 연결 순서 점검',
    '    ↳ 출처 요약: 연결 순서를 정리했다.',
    '- ETC',
    '  - [Notion] 운영 절차 정리',
    '    ↳ 출처 요약: 승인 주체와 실행 주체를 구분해 정리했다.',
    '',
  ].join('\n');
}

// What each release record shows, with fact markers replaced by their source text.
function releaseView(raw, options, config) {
  const { records, facts } = compile(raw, undefined, options, config);
  const byId = new Map(facts.facts.map(fact => [fact.id, fact.raw]));
  const shown = record => record.projection.map(line => line.text
    .replace(/\[\[fact:([^\]]+)\]\]/g, (_marker, id) => byId.get(id)).replace(/ ?\[\[source:[^\]]+\]\]/g, '')).join(' / ');
  const releases = records.records.filter(record => record.release);
  const chosen = selection => releases.filter(record => selectedIds(selection).includes(record.id)).map(shown);
  return {
    all: releases.map(shown),
    keys: [...new Set(releases.filter(record => record.releaseKey)
      .map(record => `${record.releaseKey.split(':').at(-1)} ${record.releaseVersion.join('.')}`))].sort(),
    byRule: chosen(buildTeamSummaryFallbackSelection(records)),
    // A model that picks the first release of each project; the parser then applies the required release.
    byModel: chosen(parseTeamSummarySelection(JSON.stringify({ sections: records.sections.map(section => ({ id: section.id,
      groups: [{ theme: 'delivery', items: [{ highlight: false, id: (releases.find(record => record.sectionId === section.id)
        ?? records.records.find(record => record.sectionId === section.id)).id }] }] })) }), records)),
  };
}

test('a sentence that ends in a counted word passes the check after the renderer shortens its ending', () => {
  const raw = shippedRaw(['  - [Notion] 야간 시험 정리', '    ↳ 출처 요약: 야간 시험의 재시도는 0건이다.']);
  const { records, facts, coverage } = compile(raw);
  const texts = records.records.flatMap(record => record.projection.map(line => line.text))
    .filter(text => text.startsWith('야간 시험의 재시도'));
  assert.deepEqual([...new Set(texts)].map(text => text.replace(/\[\[[^\]]+\]\]/g, '#')), ['야간 시험의 재시도는 #건임.']);
  const report = expandFactReferences(['#### 조현우', '', '- Wireless Lan', `  - ${texts[0]}`, ''].join('\n'), facts);
  const validate = options => validateAnnotatedReport(raw, report, facts,
    { sectionHeader: '#### 조현우', knownPaths: coverage.knownPaths, ...options }).validation.issues.map(issue => issue.code);
  assert.ok(validate({}).includes('fact_subject_mismatch'));
  assert.deepEqual(validate({ factContextProjection: createFactContextProjection(report,
    { catalogHash: facts.catalogHash, sourceRecordsHash: records.recordsHash, profile: TEAM_SUMMARY_PROFILE }) }), []);
});

test('a release is shown by its own title, never by a heading above it', () => {
  const sealed = releaseView(releaseLabelFixtureRaw(), { renderVersion: 6 }).all;
  assert.ok(sealed.includes('기타 릴리즈 정보 / 릴리즈 버전 4.4.4'));
  assert.ok(sealed.includes('수정 릴리즈 정보 / 릴리즈 버전 v7.7'));

  const { all, byRule } = releaseView(releaseLabelFixtureRaw());
  assert.deepEqual(all.filter(text => /릴리즈 정보/.test(text)), []);
  assert.ok(all.includes('webpart 버전 4.4.4'));
  assert.ok(all.includes('3.0.0.5 — 색 표와 눈금 파일을 싣는다'));
  assert.ok(byRule.includes('release: pkg-a 를 2.0.2 로 올린다'));
});

test('a title that carries only a longer version does not state the shorter one', () => {
  const titles = raw => releaseView(raw).all.filter(text => text.includes(' — 색 표와'));
  assert.ok(titles(releaseLabelFixtureRaw()).length > 0);
  assert.deepEqual(titles(releaseLabelFixtureRaw().replace('3.0.0.5 — 색', '3.0.0.51 — 색')), []);
  assert.ok(titles(releaseLabelFixtureRaw().replace('3.0.0.5 — 색', 'v3.0.0.5 — 색')).every(text => text.startsWith('v3.0.0.5 — 색')));
  assert.ok(titles(releaseLabelFixtureRaw().replace('3.0.0.5 — 색', 'v3.0.0.5 — 색')).length > 0);
});

test('showing the title does not turn other records of the same item into releases', () => {
  const raw = shippedRaw(['  - 기타', '    - [Notion] pkg-a 2.0.2 배포 순서 정리', '      ↳ 출처 요약: pkg-a 2.0.2 로 올린다.']);
  const count = options => compile(raw, undefined, options).records.records.filter(record => record.releaseKey?.endsWith('pkg-a')).length;
  assert.equal(count(), count({ renderVersion: 6 }));
  // The Notion record already shows this title, so the release beside it keeps to its version.
  assert.ok(releaseView(raw).all.includes('릴리즈 버전 2.0.2'));
  assert.equal(compile(raw).records.records.filter(record => /배포 순서 정리/.test(projectionText(record))).length, 1);
});

test('a version that only a note states is shown with the name the note gives it', () => {
  const shown = (...lines) => releaseView(shippedRaw(['  - 기타', ...lines])).all.filter(text => !text.startsWith('pkg-a 2.0.1'));
  for (const title of ['설정 묶음을 넣는다 (#60)', '4.4.4 파일을 넣는다 (#60)', 'pkg-c 새 릴리스 (#60)', '2.4.4.4 파일을 넣는다 (#60)', 'pkg-c 4.4.4-rc1 시험판을 만든다 (#60)', 'pkg-c 4.4.41 릴리스 (#60)', 'my-pkg-c 4.4.4 릴리스 (#60)']) {
    const texts = shown(`    - ${title}`, '  ↳ 변경: `v.txt`: pkg-c 를 4.4.4 로 올린다.');
    assert.ok(texts.includes('pkg-c 버전 4.4.4'), title);
    assert.ok(texts.every(text => !text.includes('파일을 넣음')), title);
  }
  for (const [title, text] of [['PKG-C 4.4.4 릴리스 (#60)', 'PKG-C 4.4.4 릴리스'], ['pkg-c v4.4.4 릴리스 (#60)', 'pkg-c v4.4.4 릴리스'], ['pkg-c-4.4.4 릴리스 (#60)', 'pkg-c-4.4.4 릴리스']]) {
    for (const version of ['4.4.4', 'v4.4.4']) {
      assert.deepEqual([...new Set(shown(`    - ${title}`, `  ↳ 변경: \`v.txt\`: pkg-c 를 ${version} 로 올린다.`))], [text]);
    }
  }
  // A number with a unit is not a version.
  for (const title of ['2.4GHz 연결 끊김을 막는다 (#60)', '부하를 2.4% 줄인다 (#60)', '처리량을 2.4배로 늘린다 (#60)']) {
    assert.deepEqual(shown(`    - ${title}`, '  ↳ 변경: `v.txt`: pkg-c 를 v2.4 로 올린다.'), ['pkg-c 버전 v2.4'], title);
    assert.deepEqual(shown(`    - ${title}`, '  ↳ 변경: `v.txt`: 기준 버전을 v2.4 로 올린다.'), ['릴리즈 버전 v2.4'], title);
  }
  // The name is written as in the note, and comes from the place where the version is stated.
  const raw = shippedRaw(['  - 기타', '    - 새 판을 만든다 (#60)', '  ↳ 변경: `v.txt`: PKG-C-tools 설정과 함께 PKG-C 를 4.4.4 로 올린다.']);
  const named = compile(raw).records.records.find(record => record.releaseKey?.endsWith(':pkg-c'));
  assert.deepEqual(named.sourceSpans.map(span => span.raw), ['PKG-C', '4.4.4']);
  assert.equal(named.sourceSpans[0].start, raw.indexOf('PKG-C 를'));
  assert.match(projectionText(named), /^PKG-C 버전 /);
  for (const title of ['4.4.4 용 pkg-c-tools 를 넣는다 (#60)', '4.4.4 용 pkg-cx 를 넣는다 (#60)']) {
    assert.deepEqual(shown(`    - ${title}`, '  ↳ 변경: `v.txt`: pkg-c 를 4.4.4 로 올린다.'), ['pkg-c 버전 4.4.4'], title);
  }
  assert.deepEqual(shown('    - 2.4.4.4 파일을 넣는다 (#60)', '  ↳ 변경: `v.txt`: 기준 버전을 4.4.4 로 올린다.'), ['릴리즈 버전 4.4.4']);
  // A name comes only from the line that states the version, not from a title about a longer version.
  for (const title of ['pkg-c 4.4.41 릴리즈 — 간격을 줄인다', '3.0.0.5 로 올린다 (#60)']) {
    const texts = shown(`    - ${title}`, '  ↳ 변경: `v.txt`: webpart 를 4.4.4 로 올린다.');
    assert.deepEqual(texts.filter(text => /4\.4\.4$/.test(text)), ['릴리즈 버전 4.4.4'], title);
  }
  assert.deepEqual(shown('    - 부품을 바꾼다 (#60)', '  ↳ 변경: `v.txt`: webpart 를 4.4.4 로 올려 응답을 12.5 ms 로 줄인다.'), ['webpart 버전 4.4.4']);
  // The line has to say that the package moves to this version. Otherwise it may be naming the old one.
  for (const change of ['4.4.3 에서 4.4.4 로 올린다', '4.4.3 → 4.4.4 로 올린다', '4.4.3 대신 4.4.4 로 올린다', '4.4.4 에서 5 로 올린다', '4.4.3 로컬 판에서 4.4.4 로 올린다']) {
    const texts = shown('    - 부품을 바꾼다 (#60)', `  ↳ 변경: \`v.txt\`: webpart 를 ${change}.`);
    assert.ok(texts.length > 0 && texts.every(text => /^릴리즈 버전 /.test(text)), change);
  }
  assert.deepEqual(shown('    - pkg-c 4.4.4~rc1 시험판을 만든다 (#60)', '  ↳ 변경: `v.txt`: pkg-c 를 4.4.4 로 올린다.'), ['pkg-c 버전 4.4.4']);
  // A preposition or a technical name before the version is not a name to show, and neither is a part of the version.
  for (const word of ['to', 'from', 'at', 'by', 'in', 'on', 'of', 'for', 'with', 'as', 'and', 'or', 'is', 'via', 'than', 'until', 'into', 'ver', 'rev', 'version', 'release', 'To']) {
    const texts = shown('    - 새 판을 만든다 (#60)', `  ↳ 변경: \`v.txt\`: release bump ${word} 4.4.4`);
    assert.ok(texts.length > 0 && texts.every(text => text === '릴리즈 버전 4.4.4'), `${word}: ${texts}`);
  }
  assert.deepEqual(shown('    - 새 판을 만든다 (#60)', '  ↳ 변경: `v.txt`: pkg_c 를 4.4.4 로 올린다.'), ['릴리즈 버전 4.4.4']);
  assert.ok(shown('    - 새 판을 만든다 (#60)', '  ↳ 변경: `v.txt`: pkg-c-v4.4.4 로 올린다.').every(text => /^릴리즈 버전 /.test(text)));
});

test('a name in a note is shown as the whole written word, and the report passes its check', () => {
  const release = (name, title = '부품을 바꾼다 (#60)') => {
    const raw = shippedRaw(['  - 기타', `    - ${title}`, `  ↳ 변경: \`v.txt\`: ${name} 를 4.4.4 로 올린다.`]);
    const { records, facts, coverage } = compile(raw);
    const lines = [...new Set(records.records.filter(record => record.release).map(record => record.projection[0].text))]
      .filter(text => !text.startsWith('pkg-a'));
    const report = expandFactReferences(['#### 조현우', '', '- Wireless Lan', ...lines.map(text => `  - ${text}`), ''].join('\n'), facts);
    const { validation } = validateAnnotatedReport(raw, report, facts, { sectionHeader: '#### 조현우', knownPaths: coverage.knownPaths });
    assert.deepEqual(validation.issues, [], name);
    const byId = new Map(facts.facts.map(fact => [fact.id, fact.raw]));
    return lines.map(text => text.replace(/\[\[fact:([^\]]+)\]\]/g, (_marker, id) => byId.get(id)));
  };
  const long = `part-${'x'.repeat(60)}`;
  for (const name of ['webpart', 'W9098', '88W9098', 'imx8mp', 'v2-board', '무선W9098', '_pkg', long]) {
    assert.deepEqual(release(name), [`${name} 버전 4.4.4`], name);
  }
  // Only the word itself: what stands before a bracket, a quote or a space is not a part of it.
  for (const before of ['(', '"', '새 ', 'a/']) assert.deepEqual(release(`${before}webpart`), ['webpart 버전 4.4.4'], before);
  // A quantity or a version inside the word, or a sign before it: only the version of the release is shown.
  for (const name of ['24V-board', '5GHz-radio', '1~24V-board', '2.0-board', '1.2.3-webpart', '2026-12-16-fw', 'images/2026-12-16-fw', 'pkg-3회-fw', '--webpart', '-W9098']) {
    const lines = release(name);
    assert.ok(lines.includes('릴리즈 버전 4.4.4') && lines.every(line => line.startsWith('릴리즈 버전 ')), `${name}: ${lines}`);
  }
  // The title is looked up by the same word.
  assert.deepEqual(release('88W9098', '88W9098 4.4.4 펌웨어를 넣는다 (#60)'), ['88W9098 4.4.4 펌웨어를 넣는다']);
  assert.deepEqual(release('88W9098', 'W9098 4.4.4 펌웨어를 넣는다 (#60)'), ['88W9098 버전 4.4.4']);
  assert.deepEqual(release('15/15-pkg', '15/15-pkg 4.4.4 묶음을 넣는다 (#60)'), ['릴리즈 버전 4.4.4']);
});

test('whichever record is chosen, the project ends up with the same releases as in version 6', () => {
  const titled = ['    - 3.0.0.5 — 색 표와 눈금 파일을 싣는다', '  ↳ 변경: 버전 파일에 `Version: 3.0.0.5`를 적는다.'];
  const tool = ['    - 빌드 도구를 v7.7로 갱신한다 (#70)'];
  const note = ['    - 설정 묶음을 넣는다 (#71)', '  ↳ 변경: `v.txt`: webpart 를 1.1.4 로 올린다.'];
  for (const lines of [[...titled, ...note], [...tool, ...note], [...tool, ...titled, ...note], [...titled, '    - pkg-c 1.1.4 릴리스 (#60)'], [...note, ...titled]]) {
    const raw = shippedRaw([]).replace('  - [Notion] 촬영 순서 점검\n    ↳ 출처 요약: 촬영 순서를 정리했다.', ['  - 기타', ...lines].join('\n'));
    const { records } = compile(raw);
    const inPim = records.records.filter(record => record.sectionId === 'C0001');
    const choices = options => {
      const compiledRecords = compile(raw, undefined, options).records;
      return inPim.map(({ id }) => selectedIds(parseTeamSummarySelection(JSON.stringify({ sections: compiledRecords.sections.map(section => ({ id: section.id,
        groups: [{ theme: 'delivery', items: [{ highlight: false, id: section.id === 'C0001' ? id
          : compiledRecords.records.find(record => record.sectionId === section.id).id }] }] })) }), compiledRecords)));
    };
    assert.deepEqual(choices(), choices({ renderVersion: 6 }), lines.join(' / '));
    // The named release is carried whatever was chosen, so a tool that was updated cannot take its place.
    const named = inPim.filter(record => record.releaseKey).map(record => record.id);
    assert.ok(named.length > 0 && choices().every(ids => ids.some(id => named.includes(id))), lines.join(' / '));
  }
});

// One shipped package in Wireless Lan, followed by the lines under test.
const shippedRaw = lines => [
  '#### 조현우',
  '- PIM',
  '  - [Notion] 촬영 순서 점검',
  '    ↳ 출처 요약: 촬영 순서를 정리했다.',
  '- Wireless Lan',
  '  - [Notion] pkg-a 2.0.1 릴리스',
  ...lines,
  '- ETC',
  '  - [Notion] 운영 절차 정리',
  '',
].join('\n');

// Titles whose wording says what became of the release, and how the summary shows each one.
const WORDED_TITLES = [
  ['pkg-a 2.0.2 릴리스 — 배포를 연기한다', 'pkg-a 2.0.2 릴리스 — 배포를 연기함'],
  ['pkg-a 2.0.2 릴리스 — 배포 취소 결정'],
  ['pkg-a 2.0.2 릴리스 — 배포 철회했다', 'pkg-a 2.0.2 릴리스 — 배포 철회했음'],
  ['pkg-a 2.0.2 릴리스 — 고객 전달 안 함'],
  ['pkg-a 2.0.2 릴리스 (배포 취소했음)'],
  ['pkg-a 2.0.2 릴리스 (설치하지 않음)'],
  ['release: pkg-a 2.0.2 (배포 취소했음)'],
  ['Revert "release: pkg-a 를 2.0.2 로 올린다 (#61)" (#62)', 'Revert "release: pkg-a 를 2.0.2 로 올린다"'],
  ['pkg-a 2.0.2 릴리스 실패'],
  ['pkg-a 2.0.2 릴리스 — 보드 시험 실패'],
  ['pkg-a 2.0.2 릴리스 예정'],
  ['release: pkg-a 를 2.0.2 로 올린다 — 연결 실패를 고친다 (#61)', 'release: pkg-a 를 2.0.2 로 올린다 — 연결 실패를 고친다'],
  ['연결 실패를 고치고 pkg-a 를 2.0.2 로 올린다 (#61)', '연결 실패를 고치고 pkg-a 를 2.0.2 로 올린다'],
];

// Items in which something beside the released version could be read as the release.
const MIXED_ITEMS = [
  ['    - release: pkg-a 2.0.2 (pkg-a 2.0.0 대체) (#62)'],
  ['    - pkg-a 2.0.2 · pkg-b 1.5.0 릴리스 (#62)'],
  ['    - pkg-a 2.0.2 릴리스 (#62)', '  ↳ 변경: pkg-a 2.0.2 를 `run.sh` 로 빌드하고 릴리즈 버전을 갱신한다'],
  ['    - pkg-a v2.0.2 배포 (#62)', '  ↳ 변경: pkg-a 2.0.2 로 올린다'],
  ['    - release: pkg-a 2.0.1 — 응답 지연 실측 35ms 로 줄임 (#60)', '    - release: pkg-a 를 2.0.2 로 올린다 (#61)'],
  // Only a note states the version, and a title names the package.
  ['    - pkg-a 새 릴리스 (#62)', '  ↳ 변경: pkg-a 를 2.0.2 로 올린다'],
  ['    - pkg-c 새 릴리스 (#60)', '  ↳ 변경: pkg-c 를 2.0.1 로 올린다', '    - pkg-c 새 릴리스 (#61)', '  ↳ 변경: pkg-c 를 2.0.2 로 올린다'],
  ['    - pkg-c-2.0.2 릴리스 (#62)', '  ↳ 변경: `v.txt`: pkg-c 를 2.0.2 로 올린다'],
  ['    - 설정 묶음을 넣는다 (#62)', '  ↳ 변경: `v.txt`: webpart 를 4.4.4 로 올린다'],
  ['    - 새 판을 싣는다 (#60)', '  ↳ 변경: FW 를 2.0.1 로 올린다', '    - 다음 판을 싣는다 (#61)', '  ↳ 변경: FW 를 2.0.2 로 올린다'],
  ['    - 새 릴리스를 만든다 (#62)', '  ↳ 변경: `v.txt`: pkg-a 를 2.0.2 로 올린다'],
  // Open work stays out of the text, not out of the choice.
  ['    - pkg-a 2.0.2 릴리스 보류'],
  ['    - 배포 보류 목록', '      - pkg-a 2.0.2 릴리스'],
  ['    - release: pkg-a 를 2.0.2 로 올린다 — 연결 보류 문제를 고친다 (#61)'],
  // Several releases under one heading, and one whose number another sentence also states.
  ['    - release: pkg-a 를 2.0.2 로 올린다 (#61)', '    - release: pkg-b 를 1.5.0 으로 올린다 (#62)', '    - release: pkg-c 를 1.0.0 으로 올린다 (#63)', '  - 수정', '    - release: pkg-d 를 5.0.0 로 올린다 (#64)'],
  ['    - 릴리스 (#61) — pkg-c 3.0.0', '  - 수정', '    - 릴리스 (#62) — pkg-d 4.0.0', '    - release: 2.0.1 (#63)'],
];

// Everything a selection depends on: which records there are, in which order, what each one counts
// as, and which ones exclude each other. Only the shown text and its spans are left out.
const judged = (raw, options) => compile(raw, undefined, options).records.records
  .map(({ projection: _shown, sourceSpans: _spans, factIds: _facts, sourceIds: _sources, ...rest }) => rest);

// What the fallback chooses, and what a model that picks the first release of each project ends up with.
const chosenIds = raw => [undefined, { renderVersion: 6 }].map(options => {
  const { records } = compile(raw, undefined, options);
  const first = section => records.records.find(record => record.sectionId === section.id && record.release)
    ?? records.records.find(record => record.sectionId === section.id);
  const model = { sections: records.sections.map(section => ({ id: section.id,
    groups: [{ theme: 'delivery', items: [{ id: first(section).id, highlight: false }] }] })) };
  return [buildTeamSummaryFallbackSelection(records), buildTeamSummaryFallbackSelection(records, {}, { protectResults: true }),
    parseTeamSummarySelection(JSON.stringify(model), records)].map(selectedIds);
});

test('every record that version 6 offers for a release keeps its place; only its text changes', () => {
  const busy = ['하나를', '둘을', '셋을'].map(name => `  - [Notion] 무선 순서 ${name} 정리`);
  const titled = WORDED_TITLES.flatMap(([title]) => [[`  - ${title}`], ['  - 구현', '    - 기타', `      - ${title}`]]);
  for (const lines of [...titled, ...MIXED_ITEMS.map(item => ['  - 기타', ...item])]) for (const before of [[], busy]) {
    const raw = shippedRaw([...before, ...lines]);
    assert.deepEqual(judged(raw), judged(raw, { renderVersion: 6 }), lines.join(' / '));
    const [current, sealed] = chosenIds(raw);
    assert.deepEqual(current, sealed, lines.join(' / '));
  }
  for (const lines of MIXED_ITEMS.slice(0, 6)) {
    const { byRule, byModel } = releaseView(shippedRaw(['  - 기타', ...lines]));
    for (const texts of [byRule, byModel]) assert.ok(texts.some(text => text.includes('2.0.2')), lines.join(' / '));
  }
});

test('a carried release keeps every word of its title, so a cancelled one reads as cancelled', () => {
  for (const [title, shown = title] of WORDED_TITLES) {
    const { all, byRule } = releaseView(shippedRaw(['  - 구현', '    - 기타', `      - ${title}`]));
    for (const texts of [all, byRule]) assert.deepEqual([...new Set(texts.filter(text => text.includes('2.0.2')))], [shown]);
  }
});

test('a title that cannot be shown as a sentence leaves only its version, without a name', () => {
  for (const title of ['release: pkg-a 를 2.0.2 로 올린다 — `run.c` 를 고친다 (#61)', 'release: bump pkg-a to 2.0.2', 'pkg-a 2.0.2 릴리스 — #61 을 되돌린다',
    'pkg-a 2.0.2 릴리스 보류', 'pkg-a 2.0.2 릴리스 [보드](신형 장비) (#61)', '[[보드](신형 장비)] pkg-a 2.0.2 릴리스 (#61)',
    'pkg-a 2.0.2 릴리스를 배포한다(#61)는 계획을 철회']) {
    const view = releaseView(shippedRaw(['  - 기타', `    - ${title}`]));
    assert.ok(view.all.includes('릴리즈 버전 2.0.2'), title);
    if (view.keys.includes('pkg-a 2.0.2')) assert.deepEqual(view.byRule, ['릴리즈 버전 2.0.2'], title);
    assert.ok(buildTeamSummaryPrompt(compile(shippedRaw(['  - 기타', `    - ${title}`])).records, CONFIG).includes('릴리즈 버전'), title);
  }
});

test('a title that another record already shows is not repeated for its release', () => {
  const raw = shippedRaw(['  - 기타', '    - 3.0.0.5 에서 기록이 끊기는 문제를 막는다', '      ↳ 목적: 기록을 끝까지 남긴다.',
    '      ↳ 변경: 버전 파일에 `Version: 3.0.0.5`를 적는다.', '      ↳ 검증: 단위 시험 12/12 PASS.']);
  const shown = compile(raw).records.records.map(projectionText).filter(text => /기록이 끊기는/.test(text));
  assert.equal(shown.length, 1);
  assert.deepEqual(judged(raw), judged(raw, { renderVersion: 6 }));
});

test('a release shows the nearest title, and its spans and facts are those of the text it shows', () => {
  const raw = shippedRaw(['  - 기타', '    - pkg-a 2.0.2 판에 넣을 변경을 모은다', '      - release: pkg-a 를 2.0.2 로 올린다 (#61)', '  ↳ 변경: `v.txt`: pkg-a 를 2.0.2 로 올린다.',
    '    - release: pkg-a 를 2.0.3 으로 올린다 (#62)', '  ↳ 변경: `v.txt`: pkg-a 를 2.0.3 으로 올린다.']);
  const { records, facts } = compile(raw);
  const of = version => records.records.filter(record => record.releaseKey && record.releaseVersion.join('.') === version);
  assert.deepEqual(releaseView(raw).all.filter(text => /2\.0\.2/.test(text) && !/판에/.test(text)), ['릴리즈 버전 2.0.2', '릴리즈 버전 2.0.2']);
  // The title and the note of one item state the same release. Both show the title and exclude each other.
  assert.equal(of('2.0.3').length, 2);
  for (const record of of('2.0.3')) {
    assert.deepEqual(record.sourceSpans.map(span => span.raw), ['release: pkg-a 를 2.0.3 으로 올린다']);
    assert.ok(record.sourceSpans.every(span => raw.slice(span.start, span.end) === span.raw));
    assert.deepEqual(record.factIds.map(id => `[[fact:${id}]]`), projectionText(record).match(/\[\[fact:[^\]]+\]\]/g));
    assert.deepEqual(record.factIds.map(id => facts.facts.find(fact => fact.id === id).raw), ['2.0.3']);
    assert.ok(of('2.0.3').every(other => other === record || record.conflictingIds.includes(other.id)));
  }
});

test('an unnamed version is offered as in version 6, without the heading as its name', () => {
  const only = lines => shippedRaw([]).replace('  - [Notion] 촬영 순서 점검\n    ↳ 출처 요약: 촬영 순서를 정리했다.', ['  - 수정', ...lines].join('\n'));
  const two = only(['    - release: 3.0.0.5 (#12)', '    - release: 3.0.0.6 (#13)']);
  assert.deepEqual(releaseView(two).all.map(text => text.replace(/^릴리즈 버전/, '수정 릴리즈 정보 / $&')), releaseView(two, { renderVersion: 6 }).all);
  // A project whose only record is a component version keeps it.
  const component = only(['    - `a.c` 를 고친다', '  ↳ 변경: `parts.txt`: webpart를 4.4.4로 올린다.']);
  assert.ok(releaseView(component, { renderVersion: 6 }).byRule.includes('수정 릴리즈 정보 / 릴리즈 버전 4.4.4'));
  assert.ok(releaseView(component).byRule.includes('webpart 버전 4.4.4'));
});

test('a title is not shown as a result when its own notes or headings say otherwise', () => {
  const title = '3.0.0.5 에서 기록이 끊기는 문제를 막는다', next = ['    - 화면 배치를 정리한다', '  ↳ 검증: 보드 시험 3건 실패.'];
  const shown = (notes, headings = ['  - 기타'], options = {}) => releaseView(shippedRaw([...headings, `    - ${title}`,
    '  ↳ 변경: 버전 파일에 `Version: 3.0.0.5`를 적는다.', ...notes, ...next]), options).all.filter(text => text.includes('3.0.0.5'));
  for (const notes of [[], ['  ↳ 검증: 보드 시험 3건 통과.']]) assert.deepEqual([...new Set(shown(notes))], [title]);
  for (const notes of [['  ↳ 검증: 보드 시험 3건 실패.'], ['  ↳ 검증: 단위 시험 통과.', '  ↳ 검증: 보드 시험 3건 실패.'],
    ['  ↳ 검증: 보드 시험은 보류했다.'], ['  ↳ 원인: 부품 확인이 미완료다.']]) {
    assert.deepEqual([...new Set(shown(notes))], ['릴리즈 버전 3.0.0.5'], notes.join(' / '));
    // A named release stays required, as in version 6, but claims only its version.
    assert.deepEqual(releaseView(shippedRaw(['  - 기타', '    - release: pkg-a 를 2.0.2 로 올린다 (#61)', ...notes, ...next])).byRule, ['릴리즈 버전 2.0.2']);
  }
  // A failure that the change fixes is not its result.
  assert.deepEqual([...new Set(shown(['  ↳ 목적: 연결 실패를 줄인다.', '  ↳ 검증: 보드 시험 3건 통과.']))], [title]);
  // A failure counts in whatever form the line below the title states it.
  for (const line of ['      - 검증: 보드 시험 3건 실패', '      - 보드 시험 3건 실패', '  ↳ 검증 결과: 보드 시험 3건 실패.', '  ↳ 출처 요약: 보드 시험 3건 실패.', '  ↳ 변경: 보드 시험 3건 실패.']) {
    assert.deepEqual([...new Set(shown([line]))], ['릴리즈 버전 3.0.0.5'], line);
  }
  assert.deepEqual([...new Set(shown(['  ↳ 원인: 연결 실패가 쌓였다.', '  ↳ 수정: 연결 실패를 줄인다.']))], ['릴리즈 버전 3.0.0.5']);
  assert.deepEqual([...new Set(shown(['  ↳ 원인: 연결 실패가 쌓였다.']))], [title]);
  // Neither a failure before the change nor a count next to the word is read as a pass.
  for (const line of ['2 failed, 730 passed.', '9건 통과, 3건 실패, 건너뜀 0건.', 'PASS 0 FAIL 3.', '보드 시험 실패 0건.', '보드 시험 3 failures.', '보드 시험 3건 미통과.', '수정 전 5건 실패, 수정 후 1건 실패.', '보드 시험이 이전과 같이 3건 실패.', '보드 시험 3건 실패, 이전 판으로 되돌리기로 했다.']) {
    assert.deepEqual([...new Set(shown([`  ↳ 검증: ${line}`]))], ['릴리즈 버전 3.0.0.5'], line);
  }
  assert.deepEqual([...new Set(shown(['  ↳ 변경: 설치 경로는 미정이다.']))], ['릴리즈 버전 3.0.0.5']);
  assert.deepEqual([...new Set(shown(['\t\t- 보드 시험 3건 실패']))], ['릴리즈 버전 3.0.0.5']);
  // A note of a nested item counts too.
  assert.deepEqual([...new Set(shown(['      - 재시도를 넣는다', '  ↳ 검증: 보드 시험 3건 실패.']))], ['릴리즈 버전 3.0.0.5']);
  // A heading that the collector did not add stays, as in version 6: it may say what became of the release.
  assert.deepEqual([...new Set(shown([], ['  - 기타', '   - 취소 목록']))], ['취소 목록 릴리즈 정보 / 릴리즈 버전 3.0.0.5']);
  // So does a category such as a driver or a repository name: it says what was released.
  const radio = { ...CONFIG, categories: { ...CONFIG.categories, radio: { parent: 'Wireless Lan', label: 'Radio Driver', templateKey: 'RADIO' } }, repos: { tool: { displayName: 'tool' } } };
  for (const heading of ['Radio Driver', 'tool', '취소 목록']) for (const lines of [['    - 1.3.0 — 수신 경로를 고친다 (#12)', '  ↳ 변경: 버전 파일에 `Version: 1.3.0`을 적는다.'],
    ['    - release: 1.3.0 — `a.c` 를 고친다 (#12)'], ['    - 부품을 바꾼다 (#12)', '  ↳ 변경: `v.txt`: webpart 를 1.3.0 으로 올린다.']]) {
    const texts = releaseView(shippedRaw([`  - ${heading}`, ...lines]), undefined, radio).all.filter(text => !text.startsWith('pkg-a 2.0.1'));
    assert.deepEqual([...new Set(texts)], [`${heading} 릴리즈 정보 / 릴리즈 버전 1.3.0`], lines[0]);
  }
  // Neither of them qualifies the titles below a change type inside it.
  const repos = { ...CONFIG, repos: { tool: { displayName: '도구 저장소' } } };
  const inRepository = lines => releaseView(shippedRaw(['  - 도구 저장소', ...lines]), undefined, repos).all.filter(text => !text.startsWith('pkg-a 2.0.1'));
  assert.deepEqual(inRepository(['    - release: v7.7 (#5)']), ['도구 저장소 릴리즈 정보 / 릴리즈 버전 v7.7']);
  assert.deepEqual(inRepository(['    - 기타', '      - 빌드 도구를 v7.7로 갱신한다 (#5)']), ['빌드 도구를 v7.7로 갱신함']);
  assert.ok(releaseView(shippedRaw(['  - Radio Driver', '    - 기타', '      - 1.3.0 — 수신 경로를 고친다 (#12)', '  ↳ 변경: 버전 파일에 `Version: 1.3.0`을 적는다.']), undefined, radio)
    .all.includes('1.3.0 — 수신 경로를 고친다'));
  for (const heading of ['설치 실패', '다음 분기 계획']) assert.deepEqual([...new Set(shown([], ['  - 기타', `   - ${heading}`]))], ['릴리즈 버전 3.0.0.5'], heading);
  for (const options of [{ renderVersion: 6 }, {}]) assert.deepEqual(shown([], ['  - 기타', '   - 내부 검토용'], options), []);
});

test('issue numbers are left out of a title only where that cannot change what it says', () => {
  const offered = title => releaseView(shippedRaw(['  - 기타', `    - ${title}`, '  ↳ 변경: `v.txt`: 이번 판을 3.0.0.5 로 올린다.'])).all;
  for (const [title, shown] of [
    ['release: pkg-a 를 2.0.2 로 올린다 (#61·#62 묶음)', 'release: pkg-a 를 2.0.2 로 올린다 (묶음)'],
    ['release: pkg-a 를 2.0.2 로 올린다 (작은 변경 묶음 #61~#63)', 'release: pkg-a 를 2.0.2 로 올린다 (작은 변경 묶음)'],
    ['[Notion] pkg-a 2.0.2 릴리스 (PR #61 ~ #63)', 'pkg-a 2.0.2 릴리스'],
    ['3.0.0.5 파일을 반영한다 (#62)', '3.0.0.5 파일을 반영함'],
    // The number may follow a value, which the shown text holds as a marker.
    ['pkg-a 2.0.2 릴리스 — 보드 시험 3건 (#61)', 'pkg-a 2.0.2 릴리스 — 보드 시험 3건'],
    ['Revert "새 릴리스 — pkg-a 2.0.2 (#61)" (#62)', 'Revert "새 릴리스 — pkg-a 2.0.2"'],
  ]) assert.ok(offered(title).includes(shown), title);
  assert.ok(releaseView(shippedRaw(['  - 기타', '    - 무선 드라이버 2.0.2 (#61)', '  ↳ 변경: `v.txt`: 이번 판을 2.0.2 로 올린다.'])).all.includes('무선 드라이버 2.0.2'));
  // The words may be about the number, not about the release.
  for (const note of ['#61 취소', '되돌림 #61', '배포 취소했음 #61', '#61로 대체', '작은 변경, #61', 'Closes #61, 이슈 #62', '#61~63', '#61, 62', '묶음 #61 취소', 'lib#61', '취소한 #60 뒤 묶음 #61']) {
    const texts = offered(`pkg-a 2.0.2 릴리스 (${note})`).filter(text => text.includes('2.0.2'));
    assert.deepEqual([...new Set(texts)], ['릴리즈 버전 2.0.2'], note);
  }
  for (const title of ['pkg-a 2.0.2 릴리스 — (#61) 되돌림', 'pkg-a 2.0.2 릴리스 — (#61)을 취소', 'pkg-a 2.0.2 릴리스 — (#61)', 'pkg-a 2.0.2 릴리스 — "(#61)" 취소', 'pkg-a 2.0.2 릴리스 — 되돌림 (#61), 재시도 (#62)', 'pkg-a 2.0.2 릴리스 — 되돌림 (#61) — 재시도 (#62)', 'pkg-a 2.0.2 릴리스 — 되돌림 (#61). 재시도한다']) {
    assert.deepEqual([...new Set(offered(title).filter(text => text.includes('2.0.2')))], ['릴리즈 버전 2.0.2'], title);
  }
  // A Notion title keeps the link to its page.
  const { records } = compile(shippedRaw(['  - 기타', '    - [Notion] pkg-a 2.0.2 릴리스 (PR #61)']));
  const [linked] = records.records.filter(record => record.release && projectionText(record).endsWith('릴리스 [[source:N0003]]'));
  assert.deepEqual(linked?.sourceIds, ['N0003']);
});

test('an unqualified release cannot occupy a product release slot with named evidence', () => {
  const records = {
    renderVersion: TEAM_SUMMARY_RENDER_VERSION,
    sections: [{ id: 'C0001', path: ['PIM'] }],
    records: [
      { id: 'R0001', sectionId: 'C0001', conflictingIds: [], release: true },
      {
        id: 'R0002', sectionId: 'C0001', conflictingIds: [], release: true,
        releaseKey: 'C0001|package|package:pim', releaseStage: 'package', releaseVersion: [2, 0, 0, 3],
      },
      { id: 'R0003', sectionId: 'C0001', conflictingIds: [], meaningfulMeasurement: true },
    ],
  };
  const input = { sections: [{ id: 'C0001', groups: [{
    theme: 'delivery', items: ['R0001', 'R0003'].map(id => ({ id, highlight: false })),
  }] }] };
  assert.deepEqual(selectedIds(parseTeamSummarySelection(JSON.stringify(input), records)), ['R0002', 'R0003']);
});

test('fallback canonicalizes equivalent releases before deduplication', () => {
  const records = {
    renderVersion: TEAM_SUMMARY_RENDER_VERSION,
    sections: [{ id: 'C0001', path: ['PIM'] }],
    records: [
      {
        id: 'R0001', sectionId: 'C0001', conflictingIds: [], release: true,
        meaningfulMeasurement: true, releaseKey: 'C0001|package|package:pim',
        releaseStage: 'package', releaseVersion: [2, 0, 0, 2],
      },
      {
        id: 'R0002', sectionId: 'C0001', conflictingIds: [], release: true,
        meaningfulMeasurement: true, releaseKey: 'C0001|package|package:pim',
        releaseStage: 'package', releaseVersion: [2, 0, 0, 3],
      },
      { id: 'R0003', sectionId: 'C0001', conflictingIds: [] },
    ],
  };
  const selection = buildTeamSummaryFallbackSelection(records);
  assert.deepEqual(selectedIds(selection), ['R0002', 'R0003']);
});

test('fallback preserves a measured stale release when its latest equivalent lacks the measurement', () => {
  const records = {
    renderVersion: TEAM_SUMMARY_RENDER_VERSION,
    sections: [{ id: 'C0001', path: ['PIM'] }],
    records: [
      {
        id: 'R0001', sectionId: 'C0001', conflictingIds: [], release: true,
        meaningfulMeasurement: true, releaseKey: 'C0001|package|package:pim',
        releaseStage: 'package', releaseVersion: [2, 0, 0, 2],
      },
      {
        id: 'R0002', sectionId: 'C0001', conflictingIds: [], release: true,
        releaseKey: 'C0001|package|package:pim', releaseStage: 'package',
        releaseVersion: [2, 0, 0, 3],
      },
    ],
  };
  const selection = buildTeamSummaryFallbackSelection(records);
  assert.deepEqual(selectedIds(selection), ['R0001', 'R0002']);
});

// Made-up input whose release intent and open-status classification changed after render version 3.
function classifierFixtureRaw() {
  return [
    '#### 조현우',
    '- PIM',
    '  - [Notion] 검증 규칙 설명의 보류 오탐을 줄이고 실제 보류를 판별한다',
    '    ↳ 출처 요약: 설명 문장과 실제 대기 문장을 나눠 확인했다.',
    '  - [Notion] 화면 갱신 순서 점검',
    '    ↳ 출처 요약: 화면 갱신 순서를 정리했다.',
    '- Wireless Lan',
    '  - 무선 도구 자동화',
    '    - 자동화 기준 버전 v4.7 올렸다',
    '  - [Notion] 무선 연결 순서 점검',
    '    ↳ 출처 요약: 연결 순서를 정리했다.',
    '- ETC',
    '  - [Notion] 운영 절차 정리',
    '    ↳ 출처 요약: 승인 주체와 실행 주체를 구분해 정리했다.',
    '',
  ].join('\n');
}

function sealedOutputs(raw, renderVersion) {
  const leaderHighlight = CONFIG.reportFilter.leaderHighlight;
  const records = compileSource(raw, { renderVersion });
  const selection = buildTeamSummaryFallbackSelection(records, leaderHighlight);
  const rendered = renderTeamSummarySelection(records, selection, { leaderHighlight, fallback: true });
  return {
    count: records.records.length,
    releaseIds: records.records.filter(record => record.release).map(record => record.id),
    recordsHash: hashObject(records),
    selectionHash: hashObject(selection),
    renderHash: hashObject(rendered),
    promptHash: hashObject(buildTeamSummaryPrompt(records, CONFIG)),
  };
}

// Generated by running origin/main 7773373, the code that sealed render versions 1-3,
// from a `git archive` extraction. Evidence rebuild recompiles sealed records at their
// renderVersion and requires the same hash, so these values must never change.
const MAIN_SEALED_OUTPUTS = {
  fixtureRaw: {
    1: {
      count: 20, releaseIds: ['R0016', 'R0017', 'R0018', 'R0019', 'R0020'],
      recordsHash: '464d7c9711b25ef3ab46bd8436f15c6c7c7facab426625e16069dae8e679b08a',
      selectionHash: 'f38d1f0be4a8f6d620f769f33fa6e225ffcfb206c5bb4ea1946d0ebb5cb7469c',
      renderHash: '99a25f863f405ecb43721534273fc341df3b60369870b7423952a0cf049a2d79',
      promptHash: '08505462e6138f3895804d0292cbffd1dd27cc92b1a5eb2e6928d1eeb9005065',
    },
    2: {
      count: 20, releaseIds: ['R0016', 'R0017', 'R0018', 'R0019', 'R0020'],
      recordsHash: '0763c68d2bf894d54c8d694d9b9380b62120696e308b0d67c71b6300760c51c4',
      selectionHash: 'f38d1f0be4a8f6d620f769f33fa6e225ffcfb206c5bb4ea1946d0ebb5cb7469c',
      renderHash: '99a25f863f405ecb43721534273fc341df3b60369870b7423952a0cf049a2d79',
      promptHash: '4da8c3f791c54507b83ba7afd5c1c8b4aa98504dccfbff60adb39bacf4a02cb1',
    },
    3: {
      count: 20, releaseIds: ['R0016', 'R0017', 'R0018', 'R0019', 'R0020'],
      recordsHash: 'd0dfd3009176f59c1c3d1f3fffcb395d8df8f087f5e17af57328d5a9b39e2607',
      selectionHash: 'f38d1f0be4a8f6d620f769f33fa6e225ffcfb206c5bb4ea1946d0ebb5cb7469c',
      renderHash: '99a25f863f405ecb43721534273fc341df3b60369870b7423952a0cf049a2d79',
      promptHash: '4da8c3f791c54507b83ba7afd5c1c8b4aa98504dccfbff60adb39bacf4a02cb1',
    },
  },
  'release fixture': {
    1: {
      count: 12, releaseIds: ['R0002', 'R0007', 'R0008', 'R0009', 'R0010', 'R0011', 'R0012'],
      recordsHash: '80521de0560ff7eb8f8eea85e0334d6d9be247f0cbbded0c641d1946ae20e906',
      selectionHash: '85d923041a47244a762c94924f99b2246ad4698be877f1ecbe4b637601ce0f63',
      renderHash: '3e402d146759b26030d6d1d129c7d725c14d7e6f4e4022ac9eeb9a1d0e92c2d4',
      promptHash: 'ffa3a4a73778eb45ad81dfc018f39182d54e46b0ce08bea67996eea0a4ca843a',
    },
    2: {
      count: 12, releaseIds: ['R0002', 'R0007', 'R0008', 'R0009', 'R0010', 'R0011', 'R0012'],
      recordsHash: 'b3e3638732e9ad2ad7c84b497d70525665b36641a50abead23240fc6a323fc8a',
      selectionHash: '85d923041a47244a762c94924f99b2246ad4698be877f1ecbe4b637601ce0f63',
      renderHash: '3e402d146759b26030d6d1d129c7d725c14d7e6f4e4022ac9eeb9a1d0e92c2d4',
      promptHash: '13016d0b1f814f07e77937d6367ca255a334dbb1fd161294f583c8e8928a4c9c',
    },
    3: {
      count: 12, releaseIds: ['R0002', 'R0007', 'R0008', 'R0009', 'R0010', 'R0011', 'R0012'],
      recordsHash: 'aa5b4d19bd3851fd13a2dca49638efe847bc5a0322c546b32336569cf650184e',
      selectionHash: '85d923041a47244a762c94924f99b2246ad4698be877f1ecbe4b637601ce0f63',
      renderHash: '3e402d146759b26030d6d1d129c7d725c14d7e6f4e4022ac9eeb9a1d0e92c2d4',
      promptHash: '13016d0b1f814f07e77937d6367ca255a334dbb1fd161294f583c8e8928a4c9c',
    },
  },
  'classifier fixture': {
    1: {
      count: 4, releaseIds: [],
      recordsHash: '9835a6bbc019f33783a632a3c9dda739566d5b2a1395c366044b59706d07bb68',
      selectionHash: '51fcbadd82f3e13b5108f49b34b13b727b94797ed92507049762eff0b1252151',
      renderHash: '068537af128924187caea2a99772e4f0de862352ccaf4fa0943221c27115e835',
      promptHash: '2be9ac89c0dc01a01cd921355f5f3d091e9d1cef13235a4290fb474cb459ddf8',
    },
    2: {
      count: 4, releaseIds: [],
      recordsHash: '2ef7173d6e92b68fe4cfd24052f0bc04c3a1bff280695ddcb32eb6c9623ea813',
      selectionHash: '51fcbadd82f3e13b5108f49b34b13b727b94797ed92507049762eff0b1252151',
      renderHash: '068537af128924187caea2a99772e4f0de862352ccaf4fa0943221c27115e835',
      promptHash: 'd495666bfb99fca307580fe15c896ce6d890994a70b5883e5d57348f0320e05c',
    },
    3: {
      count: 4, releaseIds: [],
      recordsHash: 'a8490b563e452eacee9341e23276c8ee0f95d5446668b07f3bcfa41fe9ed06c1',
      selectionHash: '51fcbadd82f3e13b5108f49b34b13b727b94797ed92507049762eff0b1252151',
      renderHash: '068537af128924187caea2a99772e4f0de862352ccaf4fa0943221c27115e835',
      promptHash: 'd495666bfb99fca307580fe15c896ce6d890994a70b5883e5d57348f0320e05c',
    },
  },
};

// Generated the same way from main 3c340c2, the last code that sealed render versions 4-6.
const MAIN_SEALED_DIGESTS = {
  fixtureRaw: {
    4: '88e7530d50b6d5ed7c9455c3dc82d496a5164524a3b470beb4d4c2128b7b4ea3',
    5: '557ba6e959a3a0858d4816f74282b76489b86b5799c74bf3bd2951f60f271dfb',
    6: '29a016ad5c808d95f32424db9829e60b118aa846f19d1c6f1daa3e1700347220',
  },
  'release fixture': {
    4: 'dfd3cb403a7d9c43bfbe93db01ac25cab8748a2d5d3a5c11a53aaf502e8beb4b',
    5: '7b433d00321fef816d0f2631ee7f827ac85f2292979951fb3dbfb3d5d4f68130',
    6: 'f3bfc0f9df555a4c3bd72ae195b2399c0b09b817a85f8ac4b12482f3c09a2bd2',
  },
  'classifier fixture': {
    4: '7ddbf1dd0938f780efa63586a69106380be3c99182d5bbcb3f7f54df767b04de',
    5: '96926b6d8d06d54231267530bcc59c824a321654971dfecf8bb98d26ecfbf401',
    6: 'eaf3b7b3a41157bfc2dab6b0c88bed61b53c9f642e6f34f05dcee85005bccb15',
  },
};

for (const [name, raw] of [
  ['fixtureRaw', fixtureRaw],
  ['release fixture', releaseFixtureRaw],
  ['classifier fixture', classifierFixtureRaw],
]) {
  test(`sealed render versions 1-3 rebuild the ${name} exactly as main sealed it`, () => {
    for (const renderVersion of [1, 2, 3]) {
      assert.deepEqual(sealedOutputs(raw(), renderVersion), MAIN_SEALED_OUTPUTS[name][renderVersion],
        `renderVersion ${renderVersion}`);
    }
  });

  test(`sealed render versions 4-6 rebuild the ${name} exactly as main sealed it`, () => {
    for (const renderVersion of [4, 5, 6]) {
      assert.equal(hashObject(sealedOutputs(raw(), renderVersion)), MAIN_SEALED_DIGESTS[name][renderVersion],
        `renderVersion ${renderVersion}`);
    }
  });
}

// Generated the same way from main 9cf7b53, the first code to seal render version 7 for a real meeting (2026-12-30).
// From that report on, a change to what version 7 shows needs version 8, not a new value here.
test('sealed render version 7 rebuilds every fixture exactly as main sealed it', () => {
  for (const [name, raw, digest] of [
    ['fixtureRaw', fixtureRaw, 'fb9128f58426459db25cae5d299ee8f73a3ed923ae80c1adc7f2a1b49a115c2d'],
    ['release fixture', releaseFixtureRaw, '66fcbff194c41c4e9d6b132785b3b16d32b7d7090abe88ae53e4a1df3b2521ea'],
    ['classifier fixture', classifierFixtureRaw, '6de6bd0f90e009f8141f06ac4162a672db2c5e2d7e206a8a9ea9689f8f0d5c92'],
    ['release label fixture', releaseLabelFixtureRaw, 'e1adc59b42af3c9032884c7e58527b567b7b0a83a28e83470634095a1b2bd52c'],
  ]) assert.equal(hashObject(sealedOutputs(raw(), 7)), digest, name);
});

test('sentence splitting rejects a candidate rather than cutting through a protected fact span', () => {
  const raw = fixtureRaw(['  - [Notion] 보호 구절 경계 검증', '    ↳ 출처 요약: 보호구절 앞. 뒤를 유지한다.']);
  const { records } = compile(raw, (catalog, source) => {
    const start = source.indexOf('앞. 뒤');
    return { ...catalog, facts: [...catalog.facts, {
      id: 'V9999', type: 'protected_token', raw: '앞. 뒤', semantic: null, subject: null,
      sourceLocation: { start, end: start + '앞. 뒤'.length, line: 10, column: 13 },
      sourceExcerpt: '↳ 출처 요약: 보호구절 앞. 뒤를 유지한다.', allowedNormalizations: [],
      sourceSectionPath: ['PIM'],
    }] };
  });
  assert.ok(!records.records.some(candidate => candidate.sourceSpans
    .some(span => span.raw.includes('보호구절 앞') || span.raw.includes('뒤를 유지'))));
  assert.ok(!records.records.some(candidate => projectionText(candidate).includes('V9999')));
});

test('prompt exposes protected projections while provider output remains strict IDs only', () => {
  const prompt = buildTeamSummaryPrompt(compiled, CONFIG);
  assert.match(prompt, /릴리즈 버전 \[\[fact:V\d{4}\]\]/);
  assert.doesNotMatch(prompt, /"sourceSpans"/);
  assert.match(prompt, /고객 영향과 제품 검증 결과를 우선한다/);
  assert.match(prompt, /출시와 중대한 일정 위험만 강조한다/);
  assert.match(prompt, /개인 AI 도구·비공개 운영 메모/);
  assert.doesNotMatch(prompt, /conflictingIds/);
  assert.match(prompt, /exclusiveGroups[^\n]*동시에 선택하지/);
  assert.match(prompt, /모든 project root ID/);
  assert.match(prompt, /theme.*중복/);
  const fallback = buildTeamSummaryFallbackSelection(compiled, CONFIG.reportFilter.leaderHighlight);
  assert.deepEqual(parseTeamSummarySelection(JSON.stringify(fallback), compiled,
    CONFIG.reportFilter.leaderHighlight), fallback);
  const withProse = structuredClone(fallback);
  withProse.explanation = 'provider prose';
  assert.throws(() => parseTeamSummarySelection(JSON.stringify(withProse), compiled),
    { code: 'TEAM_SUMMARY_SELECTION_INVALID' });
});

test('prompt removes ordinary Markdown destinations and bare URLs from every preview', () => {
  const records = structuredClone(compiled);
  records.records[0].projection.push(
    { depth: 1, text: '[내부 보고](https://example.com/private/report)에서 검증 결과를 확인했다.' },
    { depth: 1, text: '후속 기록은 https://private.example.test/run/42 에서 확인했다.' },
  );
  records.records[0].sourceSpans.push(
    { start: 0, end: 1, raw: 'https://raw.example.test/must-not-leak' },
  );
  const prompt = buildTeamSummaryPrompt(records, CONFIG);
  assert.match(prompt, /내부 보고에서 검증 결과를 확인/);
  assert.match(prompt, /후속 기록은 \[URL omitted\] 에서 확인/);
  assert.doesNotMatch(prompt, /https?:\/\//);
  assert.doesNotMatch(prompt, /"sourceSpans"/);
});

test('authenticated curated references render inline but their URLs never enter the AI prompt', () => {
  const reference = {
    label: '상세 분석', url: 'https://example.com/private/report', audience: 'on_request',
    pageLastEditedTime: '2026-11-10T00:00:00Z',
  };
  const notion = { title: '참조 자료 검증', summary: '공개 검증 결과를 정리했다.',
    items: ['참조 자료 검증'], reportReferences: [reference] };
  const pimBlock = [
    '  - [Notion] 참조 자료 검증',
    '    ↳ 출처 요약: 공개 검증 결과를 정리했다.',
    '    ↳ 자료: [상세 분석 · 요청 시 공유](https://example.com/private/report)',
  ].join('\n');
  const rawContent = [
    '#### 조현우', '- PIM', pimBlock,
    '- Wireless Lan', '  - WLAN 제품', '    - 무선 결과 정리', '      ↳ 목적: 연결 결과를 공유하기 위함.',
    '      ↳ 변경: 연결 조건과 정상 결과를 함께 정리했다.',
    '- ETC', '  - 보고 운영', '    - 운영 절차 정리', '      ↳ 목적: 운영 책임을 구분하기 위함.',
    '      ↳ 변경: 승인 절차와 실행 절차를 함께 정리했다.', '',
  ].join('\n');
  const autoContent = { '{{PIM}}': pimBlock,
    '{{WLAN}}': '- populated', '{{ETC}}': '- populated' };
  const sourceDetails = bindSummaryProvenance(autoContent, rawContent, [
    { templateKey: '{{PIM}}', kind: 'notion_summary', sourceIndex: 0, itemLineIndex: 0,
      parentLine: 1, startLine: 2, endLine: 2, parentText: '  - [Notion] 참조 자료 검증', sourceHash: hashObject(notion) },
    { templateKey: '{{PIM}}', kind: 'report_reference', sourceIndex: 0, itemLineIndex: 0,
      parentLine: 1, startLine: 3, endLine: 3, parentText: '  - [Notion] 참조 자료 검증', sourceHash: hashObject(notion) },
  ]);
  const snapshot = { contentHash: hashObject(rawContent), rawContent, autoContent, sourceDetails,
    sources: { notion: { data: [notion] }, git: { data: {} } } };
  const coverage = buildSourceCoverageCatalog(snapshot, CATEGORIES, { projectOnly: true });
  const facts = buildFactCatalog(rawContent, [], { knownPaths: coverage.knownPaths, teamReport: false });
  const records = buildTeamSummaryRecords(snapshot, facts, coverage, {
    ...CONFIG, repos: { 'WLAN 제품': {}, '보고 운영': {} },
  });
  const record = records.records.find(candidate => candidate.sourceIds.includes('N0001'));
  const rendered = renderTeamSummarySelection(records, {
    sections: records.sections.map(section => ({ id: section.id, groups: [{ theme: 'verification',
      items: [{ id: records.records.find(candidate => candidate.sectionId === section.id).id, highlight: false }] }] })),
  });
  assert.match(rendered, /\[상세 분석 · 요청 시 공유\]\(https:\/\/example\.com\/private\/report\)/);
  const prompt = buildTeamSummaryPrompt(records, CONFIG);
  assert.doesNotMatch(prompt, /https:\/\/example\.com\/private\/report/);
  assert.match(prompt, /상세 분석 · 요청 시 공유/);
  assert.ok(record.referenceSpans.every(span => span.kind === 'report_reference'));
});

test('selection rejects unknown, duplicate, moved, and conflicting claims', () => {
  assert.throws(() => parseTeamSummarySelection('{"sections":[null]}', compiled),
    { code: 'TEAM_SUMMARY_SELECTION_INVALID' });
  const fallback = buildTeamSummaryFallbackSelection(compiled);
  const cases = [
    value => { value.sections[0].groups[0].items[0].text = 'rewritten'; },
    value => { value.sections[0].groups[0].items[0].id = 'R9999'; },
    value => { value.sections[0].groups[0].items.push({ ...value.sections[0].groups[0].items[0] }); },
    value => { value.sections[0].groups[0].items[0].id = value.sections[1].groups[0].items[0].id; },
  ];
  for (const mutate of cases) {
    const value = structuredClone(fallback); mutate(value);
    assert.throws(() => parseTeamSummarySelection(JSON.stringify(value), compiled),
      { code: 'TEAM_SUMMARY_SELECTION_INVALID' });
  }
  const conflicting = structuredClone(compiled);
  const selected = new Set(selectedIds(fallback));
  const record = conflicting.records.find(candidate => selected.has(candidate.id)
    && conflicting.records.some(other => other.sectionId === candidate.sectionId && !selected.has(other.id)));
  const other = conflicting.records.find(candidate => candidate.sectionId === record.sectionId && !selected.has(candidate.id));
  record.conflictingIds.push(other.id); other.conflictingIds.push(record.id);
  const invalid = structuredClone(fallback);
  invalid.sections.find(section => section.id === record.sectionId).groups[0].items.push({ id: other.id, highlight: false });
  assert.throws(() => parseTeamSummarySelection(JSON.stringify(invalid), conflicting),
    { code: 'TEAM_SUMMARY_SELECTION_INVALID' });
});

function promptSections(records) {
  const line = buildTeamSummaryPrompt(records, CONFIG).split('\n').find(entry => entry.startsWith('[{"id":"'));
  return JSON.parse(line);
}

function pairsOf(groups) {
  return new Set(groups.flatMap(group => group.flatMap((left, index) =>
    group.slice(index + 1).map(right => [left, right].sort().join('|')))));
}

function withConflicts(count, conflicts) {
  const value = structuredClone(compiled);
  const template = { ...value.records[0], conflictingIds: [] };
  value.records = [
    ...value.records.filter(record => record.sectionId !== template.sectionId),
    ...Array.from({ length: count }, (_, index) => ({ ...structuredClone(template), id: `R${9001 + index}` })),
  ];
  for (const [left, right] of conflicts) {
    const [a, b] = [left, right].map(index => value.records.find(record => record.id === `R${9001 + index}`));
    a.conflictingIds.push(b.id); b.conflictingIds.push(a.id);
  }
  return { value, sectionId: template.sectionId };
}

test('prompt groups state every conflict once and add none', () => {
  // A full group of 0-3, a chain 4-5-6 where 4 and 6 may be chosen together, and 7 alone.
  const conflicts = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [4, 5], [5, 6]];
  const { value, sectionId } = withConflicts(8, conflicts);
  const section = promptSections(value).find(entry => entry.id === sectionId);
  assert.deepEqual(section.exclusiveGroups, [
    ['R9001', 'R9002', 'R9003', 'R9004'], ['R9005', 'R9006'], ['R9006', 'R9007'],
  ]);
  assert.deepEqual(pairsOf(section.exclusiveGroups),
    new Set(conflicts.map(([left, right]) => `R${9001 + left}|R${9001 + right}`)));
});

test('prompt groups cover exactly the conflicts of compiled records', () => {
  for (const raw of [fixtureRaw(), releaseFixtureRaw(), classifierFixtureRaw()]) {
    const records = compileSource(raw);
    const expected = new Set(records.records.flatMap(record =>
      record.conflictingIds.map(id => [record.id, id].sort().join('|'))));
    assert.deepEqual(pairsOf(promptSections(records).flatMap(section => section.exclusiveGroups || [])), expected);
  }
});

test('a conflict between project roots is stated in the prompt', () => {
  const value = structuredClone(compiled);
  value.records = value.records.map(record => ({ ...record, conflictingIds: [] }));
  const left = value.records[0];
  const right = value.records.find(record => record.sectionId !== left.sectionId);
  left.conflictingIds.push(right.id); right.conflictingIds.push(left.id);
  const groups = promptSections(value).flatMap(section => section.exclusiveGroups || []);
  assert.deepEqual(groups, [[left.id, right.id].sort()]);
});

test('prompt length grows with the records, not with the number of conflicts between them', () => {
  const all = count => Array.from({ length: count }, (_, left) =>
    Array.from({ length: count - left - 1 }, (_, offset) => [left, left + offset + 1])).flat();
  const length = (count, conflicts) => buildTeamSummaryPrompt(withConflicts(count, conflicts).value, CONFIG).length;
  assert.ok(length(40, all(40)) - length(40, []) < 40 * 12);
});

test('sealed render versions keep the per-record conflict list in the prompt', () => {
  for (const renderVersion of [1, 2, 3]) {
    const prompt = buildTeamSummaryPrompt(compileSource(fixtureRaw(), { renderVersion }), CONFIG);
    assert.match(prompt, /"conflictingIds":\[/);
    assert.doesNotMatch(prompt, /exclusiveGroups/);
  }
});

test('fallback selects two to three useful bundles per root plus measurement and release', () => {
  const first = buildTeamSummaryFallbackSelection(compiled, CONFIG.reportFilter.leaderHighlight);
  assert.deepEqual(first, buildTeamSummaryFallbackSelection(compiled, CONFIG.reportFilter.leaderHighlight));
  const ids = selectedIds(first);
  assert.ok(ids.length <= 12);
  for (const section of first.sections) {
    const count = section.groups.flatMap(group => group.items).length;
    assert.ok(count >= 2 && count <= 3, `${section.id}: ${count}`);
  }
  assert.ok(ids.some(id => compiled.records.find(record => record.id === id).meaningfulMeasurement));
  assert.ok(ids.some(id => compiled.records.find(record => record.id === id).release));
  const rendered = renderTeamSummarySelection(compiled, first, {
    leaderHighlight: CONFIG.reportFilter.leaderHighlight, fallback: true,
  });
  assert.match(rendered, /\[\[source:C0001\]\]/);
  assert.match(rendered, /원문 기반 대체 보고서/);
});

test('selection enforces highlight limits', () => {
  const value = buildTeamSummaryFallbackSelection(compiled);
  value.sections.flatMap(section => section.groups).flatMap(group => group.items)
    .slice(0, 3).forEach(item => { item.highlight = true; });
  assert.throws(() => parseTeamSummarySelection(JSON.stringify(value), compiled,
    CONFIG.reportFilter.leaderHighlight), { code: 'TEAM_SUMMARY_SELECTION_INVALID' });
});

test('compiler fails when a populated root has no eligible claim instead of fabricating one', () => {
  const raw = fixtureRaw().replace(/  - \[Notion\] 기존 보드[\s\S]*?(?=- Wireless Lan)/,
    '  - [Notion] `git status` 실행...\n');
  assert.throws(() => compile(raw), { code: 'TEAM_SUMMARY_RECORDS_INVALID' });
});

test('the fallback includes complete release notes with their version and source-bound details', () => {
  const change = 'OPC SetListX가 받은 목록으로 항목 목록 전체를 바꾼다. '
    + '일부 번호를 보내면 빠진 번호가 지워진다. 빈 값 요청은 NG 0x0001로 거절한다';
  const raw = fixtureRaw().replace('- Wireless Lan\n', [
    '- Wireless Lan',
    '  - CHANGELOG 2.0.2 · 바뀌는 점 — ' + change + '(#1).',
    '  - CHANGELOG 2.0.3 · 바뀌는 점 — 실제 보드 배포 승인 대기.',
    '  - CHANGELOG 2.0.4 · 바뀌는 점 — 마지막 문장이 잘림…',
    '',
  ].join('\n'));
  const { records, facts } = compile(raw);
  const notes = records.records.filter(record => record.releaseNote);
  assert.equal(notes.length, 1);
  assert.ok(notes[0].sourceSpans.some(span => span.raw === '2.0.2'));
  assert.ok(notes[0].sourceSpans.some(span => span.raw.includes('빈 값 요청은 NG 0x0001')));
  const selection = buildTeamSummaryFallbackSelection(records);
  assert.ok(selectedIds(selection).includes(notes[0].id));
  const annotated = expandFactReferences(renderTeamSummarySelection(records, selection), facts);
  const rendered = parseAnnotatedDraft(annotated).cleanContent;
  assert.match(rendered, /릴리즈 버전 2\.0\.2 · 바뀌는 점/);
  assert.match(rendered, /항목 목록 전체를 바꾼다/);
  assert.match(rendered, /빈 값 요청은 NG 0x0001로 거절함/);
  assert.doesNotMatch(rendered, /#1|마지막 문장이 잘림/);
  assert.equal(compileSource(raw, { renderVersion: 3 }).records.some(record => record.releaseNote), false);
});

test('the team summary retains the queue sizes and conditions when a selection omitted the note', () => {
  const change = '`engine=x` 인 bridge STA 의 송신 큐가 '
    + '1000 에서 100 패킷으로 줄어든다. 키가 없는 설정은 다음 bridge 시작부터 100 다. '
    + '종전 값은 `tool cfg q 1000` 으로 되돌린다(#2).';
  const raw = fixtureRaw().replace('- Wireless Lan\n', [
    '- Wireless Lan', '  - CHANGELOG 2.0.1 · 동작 변경 — ' + change, '',
  ].join('\n'));
  const legacy = compileSource(raw, { renderVersion: 4 });
  assert.ok(!legacy.records.some(record => record.releaseNote && projectionText(record).includes('송신 큐')));
  const { records, facts } = compile(raw);
  const note = records.records.find(record => record.queueChange);
  assert.ok(note);
  const original = buildTeamSummaryFallbackSelection(legacy, CONFIG.reportFilter.leaderHighlight);
  assert.ok(!selectedIds(original).includes(note.id));
  const selection = parseTeamSummarySelection(JSON.stringify(original), records, CONFIG.reportFilter.leaderHighlight);
  assert.ok(selectedIds(selection).includes(note.id));
  const rendered = parseAnnotatedDraft(expandFactReferences(renderTeamSummarySelection(records, selection), facts)).cleanContent;
  assert.match(rendered, /engine=x.*bridge STA.*1000 에서 100 패킷/);
  assert.match(rendered, /키가 없는 설정은 다음 bridge 시작부터 100/);
  assert.doesNotMatch(rendered, /tool cfg q/);
});

test('a technical Git bundle cannot turn pending board deployment into a completed title', () => {
  const title = '자동 복구를 적용한다';
  const { records } = compile(fixtureRaw([
    `  - ${title}`,
    '    ↳ 목적: 끊김 뒤 자동 복구',
    '    ↳ 변경: `cam/recover.c`에 복구 동작을 추가한다.',
    '    ↳ 검증: 실제 보드 배포는 승인 대기.',
  ]));
  assert.ok(!records.records.some(record =>
    record.sourceSpans.length === 1 && record.sourceSpans[0].raw === title));
});

test('a Git title needs a current pass and a classification for every verification clause', () => {
  const title = '연결 복구 기능을 추가한다';
  const bundle = [
    '  - ' + title,
    '    ↳ 목적: 단말 연결 복구.',
    '    ↳ 변경: `net/recovery.c`에 복구 동작을 추가한다.',
  ];
  const recordExists = (verification, renderVersion) => {
    const raw = fixtureRaw([...bundle, ...verification.map(line => '    ↳ 검증: ' + line)]);
    return compileSource(raw, { renderVersion }).records.some(record =>
      record.sourceSpans.length === 1 && record.sourceSpans[0].raw === title);
  };

  for (const verification of [
    [],
    [''],
    ['전체 시험 통과 예정.'],
    ['단위 시험 통과?'],
    ['단위 시험 통과. . .'],
    ['시험 빌드에서만 단위 시험 통과.'],
    ['보드 시험 PASS (시험 빌드에서만).'],
    ['단위 시험 통과; 실기 배포는 승인 대기.'],
    ['단위 시험 통과, 보드에는 다음 빌드부터 적용.'],
    ['단위 시험 통과.', '보드 적용은 다음 릴리즈부터.'],
    ['1,497개 통과, 실패 0개 …'],
    ['node --test --help: 535개 통과, 실패 0.'],
    ['node --test --help: 12/12 PASS.'],
    ['node --test: 11/12 PASS; shellcheck tests 4/4 PASS.'],
    ['shellcheck tests 0/0 PASS.'],
    ['node --test: 12/12 PASS (시험 빌드에서만).'],
    ['shellcheck tests 4/4 PASS; 실제 보드 배포는 승인 대기.'],
    ['shellcheck tests 4/4 PASS.', '보드 적용은 다음 릴리즈부터.'],
    ['node --test: 9007199254740992/9007199254740993 PASS.'],
    ['shellcheck tests 4/4 PASS, 실패 1개.'],
    ['node --check --help: 통과.'],
    ['node --test --watch scripts/test-*.mjs: 535개 통과, 실패 0.'],
    ['node --test --test-concurrency=2 --watch: 535개 통과, 실패 0.'],
    ['node --test lib/__tests__/*.test.js: 전체 1,441개 실행 후 통과, 실패 0.'],
    ['실패 0개.'],
    ['수정 전 소스에 새 시험만 적용하면 2개 실패.'],
    ['새 시험 통과. 수정 전 소스에 새 시험만 적용하면 2개 실패. 실제 보드 배포는 승인 대기.'],
  ]) {
    assert.equal(recordExists(verification, 3), false, JSON.stringify(verification));
  }
  const countedRun = 'node --test lib/__tests__/*.test.js: 1,497개 통과, 실패 0개, 취소 0개, skip 0개.';
  assert.ok(recordExists([countedRun + '; node --check index.js: 통과.'], 3));
  const completeRun = 'node --test lib/__tests__/*.test.js: 전체 1,441개 실행·통과, 실패 0, skip 0, cancelled 0.';
  const concurrentRun = 'node --test --test-concurrency=2 scripts/test-*.mjs: 535개 통과, 실패 0.';
  assert.ok(recordExists([completeRun], 3));
  assert.ok(recordExists([concurrentRun], 3));
  assert.equal(recordExists([completeRun + '; 결과 확인 필요.'], 3), false);
  assert.equal(recordExists([concurrentRun + '; 실제 보드 배포는 승인 대기.'], 3), false);
  assert.ok(recordExists([completeRun], 2));
  assert.ok(recordExists([concurrentRun], 2));
  assert.ok(recordExists(['회귀 시험 통과.', '수정 전 소스에 새 시험만 적용하면 2개 실패.'], 3));
  assert.ok(recordExists(['보드 시험 PASS.'], 3));
  assert.ok(recordExists(['node --test 12/12 PASS.'], 3));
  assert.ok(recordExists(['실기 4/4 PASS.'], 3));
  assert.ok(recordExists(['shellcheck tests 4 / 4 PASS.'], 3));
  assert.ok(recordExists(['PASS 4/0.'], 3));
  assert.ok(recordExists(['실제 보드 배포는 승인 대기.'], 1));
  assert.ok(recordExists(['실제 보드 배포는 승인 대기.'], 2));
});

test('a counted collector pass keeps the only Git title available for rendering', async t => {
  const title = '자동 복구를 적용한다';
  for (const result of ['node --test: 12/12 PASS', 'shellcheck tests 4/4 PASS']) {
    await t.test(result, () => {
      const raw = [
        '#### 조현우', '- PIM', `  - ${title}`,
        '    ↳ 목적: 단말 연결 복구.',
        '    ↳ 변경: `cam/recover.c`에 복구 동작을 추가한다.',
        `    ↳ 검증: ${result}.`, '',
      ].join('\n');
      const compiled = compileSource(raw, { renderVersion: 3 }, { '{{PIM}}': '- populated' });
      assert.deepEqual(compiled.records.map(record => record.sourceSpans.map(span => span.raw)), [[title]]);
      const selection = buildTeamSummaryFallbackSelection(compiled);
      assert.match(renderTeamSummarySelection(compiled, selection), /자동 복구를 적용함/);
    });
  }
});

test('readable Git and Notion bundles retain their original qualifiers', () => {
  const limit = '실제 보드 배포는 승인 대기.';
  const raw = fixtureRaw([
    '  - 자동 복구를 적용한다',
    '    ↳ 목적: 단말 연결 복구.',
    '    ↳ 변경: 복구 동작을 추가한다.',
    '    ↳ 검증: ' + limit,
    '  - [Notion] 복구 동작 점검',
    '    ↳ 출처 요약: ' + limit,
  ]);
  const prior = compileSource(raw, { renderVersion: 2 });
  const current = compileSource(raw, { renderVersion: 3 });
  assert.deepEqual(current.records, prior.records);
  for (const title of ['자동 복구를 적용한다', '복구 동작 점검']) {
    const bundle = current.records.find(record => record.sourceSpans[0].raw === title);
    assert.ok(bundle?.sourceSpans.some(span => span.raw === limit), title);
  }
});

test('a project with a rejected Git title still fails when it has no other usable claim', () => {
  const raw = [
    '#### 조현우', '- PIM', '  - 자동 복구를 적용한다',
    '    ↳ 목적: 단말 연결 복구.',
    '    ↳ 변경: `cam/recover.c`에 복구 동작을 추가한다.',
    '    ↳ 검증: 실제 보드 배포는 승인 대기.',
    '- Wireless Lan', '  - [Notion] 무선 연결 점검',
    '- ETC', '  - [CC] 운영 환경 정리', '',
  ].join('\n');
  assert.throws(() => compileSource(raw), { code: 'TEAM_SUMMARY_RECORDS_INVALID' });
});
