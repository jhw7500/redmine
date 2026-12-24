const {test} = require('node:test');
require('./helpers/console-to-stderr');
const assert = require('node:assert/strict');
const raw = require('../../repo-config.json');
const {buildAiPrompt} = require('../publisher');
const {buildFactCatalog} = require('../fact-catalog');
const {annotateFactReferences} = require('../fact-references');
const {evaluateSummaryQuality} = require('../summary-quality-gate');
const {standaloneMeasurementFactIds} = require('../verdict-evidence');

const header = '#### <span style="color:blue">조현우</span>';
const config = () => ({
  categories:{app:{parent:'PIM',label:'Application'}, etc:{parent:'ETC',label:null}},
  env:{sectionHeader:header,reportDepth:3,reportAudience:'team'},
  depthProfiles:raw.depthProfiles,
  reportFilter:{...raw.reportFilter,leaderHighlight:{enabled:true,maxLines:10}},
});
const report = `${header}\n- PIM\n  - 녹화 안정성\n    - <u>마지막 영상 누락 문제 수정</u>\n      - 문제 장비의 영상 저장 결과 확인\n- ETC\n  - 웹 GPT·MCP 터널링\n    - 승인 후 원격 명령 실행 접수 개선\n  - 빌드 서버 운영\n    - <u>전력 설정 유지와 발열 감소 확인</u>\n`;

test('team summary accepts content-dependent indentation and important ETC outcomes', () => {
  assert.deepEqual(evaluateSummaryQuality(report,config()).blocking,[]);
});

test('team summary rejects implementation identifiers in rendered content', () => {
  for (const detail of ['`camera_start()` 오류 수정','camera_start() 오류 수정','camera.c 수정','git status 실행','src/camera.c 수정','커밋 a12b34c 반영','srcversion 값 확인','srcversion: 한글 값 확인',
    'ChangeIpAddress 동작 수정','ChangeIp 복원 확인','Reset 결과 오분류 수정','journal 보존 확인','cts-wlan 설치 완료','KeepAlive 시각 정합',
    'JOURNAL 보존 확인','reset 동작 수정','CTS-WLAN 설치 확인','changeIp 복원 확인','ResetNotice 통지 수정','depth3 요약본 게시','freeform 요약본 생성']) {
    const result=evaluateSummaryQuality(report.replace('문제 장비의 영상 저장 결과 확인',detail),config());
    assert.ok(result.blocking.some(i=>i.code==='implementation_identifier'),detail);
  }
});

test('team summary accepts canonical algorithm and explicitly described CTS-WLAN business names', () => {
  for (const outcome of [
    '공통 Ed25519 키 사내 보관과 SoC UID 결합 방식 정리',
    '무선랜모듈 제품명 CTS-WLAN과 발주 코드 CTS-WLAN-aabc-dd-eeee-ffff 체계 정리',
    'wlan-opc 통신 사양서 R2에 DFK 회신과 요구·응답 통합표, 필드별 예제, 제품명 CTS-WLAN 반영',
  ]) {
    const summary=report.replace('문제 장비의 영상 저장 결과 확인',outcome);
    assert.deepEqual(evaluateSummaryQuality(summary,config()).blocking,[],outcome);
  }
});

test('team summary business-name exceptions stay token-scoped', () => {
  for (const outcome of [
    '제품명 CTS-WLAN 반영과 커밋 a12b34c 확인',
    'Ed25519 키 적용과 커밋 a12b34c 확인',
    'Ed25519() 오류 확인',
    'Ed25519.js 수정',
    '제품명 CTS-WLAN() 오류 확인',
    '제품명 CTS-WLAN.js 수정',
    '제품명 CTS-WLAN-extra 반영',
    '비제품명 CTS-WLAN 반영',
    '내부제품명 CTS-WLAN 반영',
    'foo-제품명 CTS-WLAN 반영',
    'foo_제품명 CTS-WLAN 반영',
    '제품명 CTS-WLAN내부도구 반영',
    '제품명 CTS-WLAN\u200b내부도구 반영',
    '제품명 CTS-WLAN\u0301 반영',
    '제품명\uFEFFCTS-WLAN 반영',
    '미발주 코드 CTS-WLAN 반영',
    'foo-발주 코드 CTS-WLAN-aabc-dd-eeee-ffff 반영',
    '발주\uFEFF코드 CTS-WLAN-aabc-dd-eeee-ffff 반영',
    '발주 코드 CTS-WLAN-extra 반영',
    '제품명 cts-wlan 반영',
    '내부 cts-wlan 설치 완료',
    'Ed25519abcdef 키 확인',
    'Ed25519-helper 키 확인',
    'Ed25519_key 키 확인',
    'ed25519 키 확인',
  ]) {
    const result=evaluateSummaryQuality(report.replace('문제 장비의 영상 저장 결과 확인',outcome),config());
    assert.ok(result.blocking.some(i=>i.code==='implementation_identifier'),outcome);
  }
});

test('team summary keeps release versions and meaningful numeric measurements', () => {
  for (const outcome of [
    '제품 릴리즈 0.6.3+jhw.camera16 설치 및 녹화 확인',
    '정식 릴리즈 0.7.1 시험 장비 설치 완료',
    '추가 배포본 0.7.2 제작 및 패키지 검증 완료',
    '복구 요청 접수부터 동작 시작까지 10→5.2초로 단축',
    '재시작 정지 구간 약 17초/35초에서 9.6~9.8초로 단축',
    '같은 부하대의 20분 관찰에서 최고 온도 93°C→78°C로 감소 확인',
    '전력 제한 150W 적용 및 유지 확인',
    '실측 저장량 1000000바이트 확인',
    '전송 용량 128MB 확인',
  ]) {
    const measured=report.replace('문제 장비의 영상 저장 결과 확인',outcome);
    assert.deepEqual(evaluateSummaryQuality(measured,config()).blocking,[],outcome);
  }
});

test('team summary rejects sentence-style endings and sentences joined on one line', () => {
  const cases=[['문제 장비의 저장 결과를 확인했습니다.','report_sentence_ending'],
    ['문제 장비의 저장 결과를 확인했다.','report_sentence_ending'],
    ['문제 확인.조치 완료','multiple_sentences_per_line'],
    ['문제 장비의 저장 결과 확인. 전달본 구성 수정','multiple_sentences_per_line']];
  for (const [detail,code] of cases) {
    const result=evaluateSummaryQuality(report.replace('문제 장비의 영상 저장 결과 확인',detail),config());
    assert.ok(result.blocking.some(i=>i.code===code),detail);
  }
});

test('team summary respects configured highlight maximum and disabled highlighting', () => {
  const exact=config();
  exact.reportFilter.leaderHighlight.maxLines=2;
  assert.deepEqual(evaluateSummaryQuality(report,exact).blocking,[]);

  const limited=config();
  limited.reportFilter.leaderHighlight.maxLines=1;
  assert.ok(evaluateSummaryQuality(report,limited).blocking.some(i=>i.code==='highlight_limit_exceeded'));
  limited.reportFilter.leaderHighlight.enabled=false;
  assert.ok(evaluateSummaryQuality(report,limited).blocking.some(i=>i.code==='highlight_disabled'));

  const hidden=config();
  hidden.reportFilter.leaderHighlight.enabled=false;
  const withoutVisibleHighlights=report.replace(/<u>([^<]+)<\/u>/g,'$1')
    .replace('영상 저장 결과 확인','영상 저장 결과 확인 <!-- <u>숨은 강조</u> -->');
  assert.deepEqual(evaluateSummaryQuality(withoutVisibleHighlights,hidden).blocking,[]);
});

test('legacy summaries keep their existing quality contract', () => {
  const legacy=config();
  delete legacy.env.reportAudience;
  const content=report.replace('문제 장비의 영상 저장 결과 확인','`camera_start()` 결과를 확인했습니다.');
  assert.deepEqual(evaluateSummaryQuality(content,legacy).blocking,[]);
});

test('a large team report source fits the existing AI input limit without truncation', () => {
  const source='장비의 녹화와 고객 통신 검증 기록\n'.repeat(4750);
  assert.ok(source.length>85000);
  const c=config();
  const prompt=buildAiPrompt(source,c,new Date('2026-10-21T00:00:00+09:00'));
  assert.ok(prompt.length<=100000,`prompt ${prompt.length} exceeds 100000`);
  assert.ok(prompt.includes(source));
});

test('team prompt advertises only measurements that can stand without verdict context', () => {
  const source=[
    header,
    '- ETC',
    '  - 보고 자동화 응답 시간 10→5.2초 단축',
    '  - 보드 검사 FAIL',
    '    - 오류 복구 시간 9→3초 단축',
    '  - 패키지 제작 완료',
    '    - 릴리즈 v1.2.3',
  ].join('\n');
  const catalog=buildFactCatalog(source,[],{teamReport:true,knownPaths:[['ETC']]});
  const annotated=annotateFactReferences(source,catalog)
    .replace('- ETC','- ETC [[source:C0001]]');
  const prompt=buildAiPrompt(annotated,config(),
    new Date('2026-10-21T00:00:00+09:00'),{factCatalog:catalog,factInputMode:'inline_refs',
      standaloneMeasurementFactIds:standaloneMeasurementFactIds(source,catalog)});
  const evidence=prompt.match(/수치 근거 선택:\n([\s\S]*?)\n\n강조 기준:/)?.[1];

  assert.ok(evidence,'team prompt must contain the evidence selection block');
  assert.match(evidence,/\[\[fact:M0001\]\].*보고 자동화 응답 시간 10→5\.2초 단축/);
  assert.doesNotMatch(evidence,/\[\[fact:M0002\]\]|오류 복구 시간 9→3초 단축/);
  assert.match(evidence,/\[\[fact:M0003\]\].*릴리즈 버전 v1\.2\.3/);
  assert.match(prompt,/표식 없는 결과 문장은.*원문 사실을 추가하지 않는 범위에서 합성/);
  assert.match(prompt,/판정이 연결된 측정은.*판정 절의 계층·대상·조건.*그대로 보존/);
  assert.match(prompt,/단계 근거가 없으면.*중립적인 릴리즈 정보/);
  assert.match(prompt,/ETC.*팀 업무에 영향을 준.*운영 성과/);
  assert.doesNotMatch(evidence,/예를 들어/);
  assert.match(prompt,/병합 시각.*후속/);
  assert.match(prompt,/이슈 목표.*완료/);
  assert.match(prompt,/경고.*대상.*전체/);
});

test('team context associates merge order and limitations with the matching change only',()=>{
  const {annotateTeamChanges}=require('../team-change-context');
  const source=[header,'- PIM','  - 입력 범위 확대','  ↳ 목적: 모든 형식 지원',
    '  - 범위 제한','  ↳ 검증: 로컬 시험…','  - 입력 범위 확대','- ETC','  - 범위 제한'].join('\n');
  const records=[
    {category:'app',mergedAt:'2026-01-03T00:00:00Z',usedEvidence:['pull_request_title','linked_issue'],
      renderedItem:'fix(io): 입력 범위 확대\n  ↳ 목적: 모든 형식 지원'},
    {category:'app',mergedAt:'2026-01-01T00:00:00Z',usedEvidence:['pull_request'],
      renderedItem:'범위 제한\n  ↳ 검증: 로컬 시험…',pullRequest:{contract:{fields:{
        Validation:'로컬 시험'.repeat(120)+'\n- 보드 시험은 하지 않았다. 숨겨진 본문',
        'Impact and risks':'첫 준비에서 실패한 뒤 복구했다.'}}}},
  ];
  records.push({category:'app',commit:{},renderedItem:'입력 범위 확대'});
  const annotated=source.replace('모든 형식','[[fact:Q0001]] 형식');
  const snapshot={rawContent:source,sources:{git:{changeEvidence:{records}}}};
  const lines=annotateTeamChanges(annotated,snapshot,config()).split('\n');
  assert.match(lines[2],/2026-01-03.*이슈 목표/);
  assert.equal(lines[3],'');
  assert.ok(annotated.includes('[[fact:Q0001]]'));
  assert.match(lines[4],/2026-01-01.*실기 미검증.*실패/);
  assert.doesNotMatch(lines.join('\n'),/숨겨진 본문/);
  assert.match(lines[6],/개별 커밋/);
  assert.deepEqual(lines.slice(7),annotated.split('\n').slice(7));
  assert.equal(annotateTeamChanges(annotated,{rawContent:source},config()),annotated);
  records.push({...records[0],mergedAt:'2026-01-04T00:00:00Z'});
  assert.throws(()=>annotateTeamChanges(annotated,snapshot,config()),{code:'TEAM_CHANGE_AMBIGUOUS'});
  records.pop();
  const repeated=source.replace('- ETC','  - 범위 제한\n  ↳ 검증: 로컬 시험…\n- ETC');
  assert.throws(()=>annotateTeamChanges(repeated,{...snapshot,rawContent:repeated},config()),
    {code:'TEAM_CHANGE_AMBIGUOUS'});
  for(const input of [annotated+'\n',annotated.split('\n').slice(1).join('\n')]) {
    assert.throws(()=>annotateTeamChanges(input,snapshot,config()),{code:'TEAM_CHANGE_LINE_MISMATCH'});
  }
});

test('team changes with the same translated title stay scoped to their template subcategory',()=>{
  const {projectTeamChanges}=require('../team-change-context');
  const c={...config(),categories:raw.categories,translationRules:[{pattern:/^Update/,replacement:'갱신'}]};
  const records=['pimApp','pimDriverCam','wlanApp','wlanDriver'].map((category,i)=>({
    category,renderedItem:'fix(io): Update 설정',mergedAt:'2026-01-0'+(i+1)+'T00:00:00Z',
  }));
  const rawContent=[header,'- PIM','  - Application','    - 갱신 설정','  - Camera Driver',
    '    - 수정','      - 갱신 설정','  - Test/Analysis','    - 갱신 설정',
    '- Wireless Lan','  - Application','    - 갱신 설정','  - Driver','    - 갱신 설정'].join('\n');
  const project=()=>projectTeamChanges({rawContent,sources:{git:{changeEvidence:{records}}}},c);
  const {labels}=project();
  assert.deepEqual([...labels.keys()],[3,6,11,13]);
  [3,6,11,13].forEach((line,i)=>assert.ok(labels.get(line).includes('2026-01-0'+(i+1))));
  records.push({...records[0],mergedAt:'2026-01-05T00:00:00Z'});
  assert.throws(project,{code:'TEAM_CHANGE_AMBIGUOUS'});
});

test('a flat change named like a subcategory keeps its label and hides its issue goal',()=>{
  const {projectTeamChanges,annotateTeamChanges}=require('../team-change-context');
  const goal='  ↳ 목적: 처리 지연 20→8초 단축';
  const record={category:'app',renderedItem:'fix: Application\n'+goal,
    mergedAt:'2026-01-02T00:00:00Z',usedEvidence:['linked_issue']};
  const rawContent=[header,'- PIM','  - Application',goal].join('\n');
  const snapshot={rawContent,sources:{git:{changeEvidence:{records:[record]}}}};
  const projection=projectTeamChanges(snapshot,config());
  assert.deepEqual([...projection.omittedLines],[3]);
  assert.match(projection.labels.get(2),/2026-01-02.*이슈 목표/);
  assert.doesNotMatch(annotateTeamChanges(rawContent,snapshot,config()),/20→8초/);
  record.renderedItem='fix: Application';
  const flat={...snapshot,rawContent:rawContent.split('\n').slice(0,3).join('\n')};
  assert.deepEqual([...projectTeamChanges(flat,config()).labels.keys()],[2]);
  const nested={...flat,rawContent:flat.rawContent+'\n\n    - Application'};
  assert.deepEqual([...projectTeamChanges(nested,config()).labels.keys()],[4]);
});

test('duplicate linked issue provenance stops team generation before any AI call',async t=>{
  const fs=require('node:fs');
  const {runGenerateV2}=require('../../index');
  const {sealSnapshot,writeJsonAtomic}=require('../report-artifact');
  const {setupSnapshot,makeSpawnMarker}=require('./helpers/report-run-fixture');
  const item='입력 처리 개선\n  ↳ 목적: 모든 형식 지원';
  const fixture=setupSnapshot(t,{rawContent:header+'\n- PIM\n  - '+item+'\n',
    categories:{app:{parent:'PIM',label:null,templateKey:'APP'}},autoContent:{'{{APP}}':'  - '+item}});
  const records=[5,6].map(number=>({number,category:'app',renderedItem:'fix(io): '+item,
    usedEvidence:['pull_request_title','linked_issue'],mergedAt:'2026-01-02T00:00:00Z'}));
  writeJsonAtomic(fixture.snapshotPath,sealSnapshot({...fixture.snapshot,sources:{git:{changeEvidence:{records}}}}));
  Object.assign(fixture.config.env,{aiSummarize:true,reportAudience:'team',claudeCli:makeSpawnMarker(fixture)});
  await assert.rejects(runGenerateV2(fixture.config,fixture.meetingDate),{code:'TEAM_CHANGE_AMBIGUOUS'});
  const state=JSON.parse(fs.readFileSync(fixture.generationStatePath,'utf8'));
  assert.equal(state.status,'failed');
  assert.equal(state.errorCode,'TEAM_CHANGE_AMBIGUOUS');
  assert.equal(fs.existsSync(fixture.spawnMarkerPath),false);
  assert.equal(fs.existsSync(state.runDir),false);
});

test('team generation rejects a shifted source before starting an AI run',async t=>{
  const fs=require('node:fs');
  const {runGenerateV2}=require('../../index');
  const {setupSnapshot,makeSpawnMarker}=require('./helpers/report-run-fixture');
  const fixture=setupSnapshot(t,{rawContent:header+'\n- PIM\n  - 입력 처리 개선\n',
    categories:{app:{parent:'PIM',label:null,templateKey:'APP'}},autoContent:{'{{APP}}':'  - 입력 처리 개선'}});
  Object.assign(fixture.config.env,{aiSummarize:true,reportAudience:'team',claudeCli:makeSpawnMarker(fixture)});
  await assert.rejects(runGenerateV2(fixture.config,fixture.meetingDate,{
    annotateSourceCoverageReferences:source=>source+'\n',
  }),{code:'TEAM_CHANGE_LINE_MISMATCH'});
  const state=JSON.parse(fs.readFileSync(fixture.generationStatePath,'utf8'));
  assert.equal(state.status,'failed');
  assert.equal(state.errorCode,'TEAM_CHANGE_LINE_MISMATCH');
  assert.equal(fs.existsSync(fixture.spawnMarkerPath),false);
  assert.equal(fs.existsSync(state.runDir),false);
});

test('team gate rejects combined zero counts and unfinished measurement fragments',()=>{
  const check=text=>evaluateSummaryQuality(header+'\n- ETC\n  - '+text,config()).blocking;
  assert.equal(check('동작 변경 〔검토용 참고〕')[0]?.code,'review_label_leak');
  for(const text of ['경고와 요청 오류 0건 확인','경고와 오류가 0건','경고와 오류는 0건',
    '실패와 누락이 0건','실패와 누락은 0건','경고/오류 0건','경고 & 오류 0건','경고 그리고 오류 0건',
    '경고 + 오류 0건','경고 및 오류가 0건']) {
    assert.ok(check(text).some(issue=>issue.code==='combined_zero_count'),text);
  }
  assert.deepEqual(check('경고가 0건이고 오류는 0건 확인'),[]);
  assert.equal(check('응답이 준비 시간만큼(시험 환경)')[0]?.code,'unfinished_claim');
  for(const text of ['응답이 준비 시간만큼…','장애 때문에…','장애 때문에...','장애 때문에… (시험 환경)']) {
    assert.ok(check(text).some(issue=>issue.code==='unfinished_claim'),text);
  }
  assert.deepEqual(check('경고 0건 / 오류 0건'),[]);
  assert.deepEqual(check('오류 수정 후 경고 0건'),[]);
  assert.deepEqual(check('요청 지연 경고 0건 확인'),[]);
  assert.deepEqual(check('요청 오류 0건과 전송 경고 0건 확인'),[]);
});

test('only a later merge containing the exact review commit allows omission',()=>{
  const {annotateTeamChanges}=require('../team-change-context');
  const base={category:'app',owner:'org',repository:'sample'};
  const records=[
    {...base,number:5,mergedAt:'2026-01-01T00:00:00Z',renderedItem:'feat(io): 입력 추가'},
    {...base,number:6,coveredCommitShas:['a'.repeat(40)],mergedAt:'2026-01-02T00:00:00Z',renderedItem:'fix(io): 입력 확대'},
    {...base,commit:{hash:'a'.repeat(40)},renderedItem:'fix(io): 임시 제한\n  ↳ 목적: PR #5 리뷰 지적 반영'},
  ];
  const source=header+'\n- PIM\n  - 입력 추가\n  - 임시 제한\n  ↳ 목적: PR #5 리뷰 지적 반영\n  - 입력 확대';
  const snapshot={rawContent:source,sources:{git:{changeEvidence:{records}}}};
  const render=()=>annotateTeamChanges(source,snapshot,config());
  assert.doesNotMatch(render(),/임시 제한|리뷰 지적/);
  assert.match(render(),/입력 확대/);
  const hash=records[2].commit.hash;
  delete records[2].commit.hash;
  assert.match(render(),/임시 제한/);
  records[2].commit.hash=hash;
  for(const change of [{coveredCommitShas:[]},{coveredCommitShas:['b'.repeat(40)]},{repository:'other'},{renderedItem:'fix(network): 입력 확대'},
    {mergedAt:records[0].mergedAt}]) {
    const original=records[1];
    records[1]={...original,...change};
    assert.match(render(),/임시 제한/);
    records[1]=original;
  }
});

test('ratio previews describe only the references present in the current input',()=>{
  const facts=['24%','31%'].map((raw,index)=>({id:'Q000'+(index+1),raw,type:'measured_quantity'}));
  const prompt=buildAiPrompt('한도 [[fact:Q0001]]',config(),null,{factCatalog:{facts},factInputMode:'inline_refs'});
  assert.match(prompt,/Q0001=24%/);
  assert.doesNotMatch(prompt,/Q0002=31%/);
});

test('hidden review and issue measurements are neither offered nor required',()=>{
  const {annotateTeamChanges,projectTeamChanges}=require('../team-change-context');
  const {validateAnnotatedReport}=require('../fact-validator');
  const base={category:'app',owner:'org',repository:'sample'};
  const earlier='임시 제한\n  ↳ 목적: PR #5 리뷰 지적 반영\n  ↳ 검증: 응답 지연 10→5초 단축';
  const latest='입력 확대\n  ↳ 목적: 대기 시간 20→8초 단축';
  const records=[
    {...base,number:5,mergedAt:'2026-01-01T00:00:00Z',renderedItem:'feat(io): 입력 추가'},
    {...base,commit:{hash:'a'.repeat(40)},renderedItem:'fix(io): '+earlier},
    {...base,number:6,coveredCommitShas:['a'.repeat(40)],mergedAt:'2026-01-02T00:00:00Z',renderedItem:'fix(io): '+latest,
      usedEvidence:['pull_request_title','linked_issue']},
  ];
  const source=[header,'- PIM','  - 입력 추가','  - '+earlier,'  - '+latest].join('\n');
  const snapshot={rawContent:source,sources:{git:{changeEvidence:{records}}}};
  const knownPaths=[['PIM']];
  const options={teamReport:true,standaloneMeasurementsOnly:true,knownPaths};
  const original=buildFactCatalog(source,[],options);
  const promptFor=catalog=>buildAiPrompt(annotateTeamChanges(annotateFactReferences(source,catalog),snapshot,config()),
    config(),null,{factCatalog:catalog,factInputMode:'inline_refs',
      standaloneMeasurementFactIds:standaloneMeasurementFactIds(source,catalog)});
  assert.ok(original.facts.some(f=>f.type==='measurement_claim'));
  assert.doesNotMatch(promptFor(original),/10→5초|20→8초/);
  const {omittedLines}=projectTeamChanges(snapshot,config());
  assert.deepEqual([...omittedLines],[3,4,5,7]);
  const catalog=buildFactCatalog(source,[],{...options,omittedLines});
  assert.equal(catalog.facts.some(f=>f.id.startsWith('M')),false);
  assert.deepEqual(catalog.facts,original.facts.filter(f=>!f.id.startsWith('M')));
  const draft=header+'\n- PIM\n  - 입력 확대\n';
  const validate=c=>validateAnnotatedReport(source,draft,c,{sectionHeader:header,knownPaths}).validation;
  assert.ok(validate(original).issues.some(i=>i.code==='measurement_claim_omitted'));
  assert.equal(validate(catalog).status,'PASS');
  const retained=buildFactCatalog(source+'\n  - 입력 지연 12→6초 단축',[],{...options,omittedLines});
  assert.deepEqual(retained.facts.filter(f=>f.id.startsWith('M')).map(f=>f.display),['입력 지연 12→6초 단축']);
});

test('excluded review and issue scalar IDs cannot reconstruct claims after catalog reload',()=>{
  const {buildReportCatalog,validateReportWithTeamContext}=require('../team-change-context');
  const {expandFactReferences}=require('../fact-references');
  const {hashObject}=require('../report-artifact');
  const knownPaths=[['PIM']];
  const prefix=header+'\n- PIM\n  - ';
  const source=prefix+'입력 확대\n  ↳ 검증: 응답 지연 10→5초 단축\n  ↳ 목적: 대기 시간 20→8초 단축\n  - 정상 처리 4건';
  const options={knownPaths,teamReport:true,omittedLines:new Set([3,4])};
  const catalog=JSON.parse(JSON.stringify(buildReportCatalog(source,[],options)));
  const {facts,schemaVersion}=catalog;
  assert.equal(catalog.catalogHash,hashObject({facts,schemaVersion}));
  const validate=draft=>validateReportWithTeamContext(source,draft,catalog,null,{sectionHeader:header,knownPaths}).validation;
  const rows=expandFactReferences(annotateFactReferences(source,catalog),catalog).split('\n');
  for(const line of options.omittedLines) {
    const ids=facts.filter(f=>f.sourceLocation.line===line+1).map(f=>f.id);
    assert.equal(ids.length,2);
    const result=validate(prefix+rows[line].trim());
    assert.equal(result.status,'FAIL');
    assert.deepEqual(result.issues.filter(i=>i.code==='fact_evidence_mismatch').map(i=>i.factId),ids);
  }
  assert.equal(validate(prefix+rows[5].slice(4)).status,'PASS');
});

test('structured commit limitations follow the selected evidence even after display clipping',()=>{
  const {annotateTeamChanges}=require('../team-change-context');
  const contract={classification:'v1-valid',fields:{Validation:'로컬 시험 '.repeat(80)+'보드 시험은 하지 않았다. 비공개 문구',
    'Impact and risks':'복구 실패'}};
  const item='입력 범위 제한\n  ↳ 검증: 로컬 시험…';
  const source=[header,'- PIM','  - '+item].join('\n');
  const record={category:'app',renderedItem:'fix(io): '+item,mergedAt:'2026-01-02T00:00:00Z',
    usedEvidence:['pull_request_title','structured_commit'],coveredCommits:[{contract:{classification:'legacy'}},{contract}]};
  const render=entry=>annotateTeamChanges(source,{rawContent:source,sources:{git:{changeEvidence:{records:[entry]}}}},config());
  assert.match(render(record),/병합 시각.*실기 미검증.*실패/);
  assert.doesNotMatch(render(record),/비공개 문구/);
  assert.match(render({category:'app',renderedItem:item,commit:{contract},usedEvidence:['structured_commit']}),
    /개별 커밋.*실기 미검증.*실패/);
  assert.doesNotMatch(render({...record,usedEvidence:['pull_request_title']}),/실기 미검증|실패/);
  assert.doesNotMatch(render({...record,coveredCommits:[{contract:{classification:'v1-valid',fields:{Validation:'통과'}}},{contract}]}),
    /실기 미검증|실패/);
});

test('team projection follows collector destinations and repository-prefixed scopes',async t=>{
  const {collectAll}=require('../collector');
  const {projectTeamChanges,annotateTeamChanges}=require('../team-change-context');
  const fs=require('node:fs');
  const body=['### Contract version','v1','','### Why','PR #5 리뷰 지적 반영','',
    '### Changes','- 임시 제한 적용','','### Validation','- 응답 지연 10→5초 단축','','### References','#5'].join('\n');
  const prBody=['### Contract version','v1','','### Summary','입력 처리 개선','','### Changes','- 입력 허용',
    '','### Validation','- 보드 시험은 하지 않았다.','','### Impact and risks','기존 설정 유지',
    '','### Related issue','Closes #42'].join('\n');
  const issueBody=['### Contract version','v1','','### Context and problem','처리 지연','',
    '### Goal','대기 시간 20→8초 단축','','### Non-goals','다른 경로는 제외한다.','',
    '### Acceptance criteria','- [ ] 처리 지연 감소','','### Constraints and impact','호환성 유지'].join('\n');
  for(const [category,prefix,subject,group] of [
    ['etc','','Update input','도구'],
    ['app','','Update workflow','자동화'],
    ['app','repo: ','Update input',null],
  ]) await t.test(prefix+category+' '+subject,async t=>{
    const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'team-context-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const git=(...args)=>require('node:child_process').execFileSync('git',['-C',dir,...args],{
      env:{...process.env,GIT_AUTHOR_DATE:'2026-01-02T00:00:00Z',GIT_COMMITTER_DATE:prefix?'2026-01-02T12:00:00Z':'2026-01-02T00:00:00Z'},
    });
    git('init','-q');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-q','--allow-empty',
      '-m',prefix+'fix(io): '+subject+' 임시 제한','-m',body);
    const c=config();
    Object.assign(c.env,{githubOwner:'org',githubToken:'fixture',authorMatch:''});
    c.categories.app.templateKey='APP';
    c.categories.etc.templateKey='ETC';
    Object.assign(c,{repos:{sample:{path:dir,category,changelog:false}},displayNames:{sample:'도구',automation:'자동화'},
      pathSignals:[],trivialPatterns:[],translationRules:[{pattern:/Update/,replacement:'갱신'}],
      commitTypes:{fix:{label:'수정',linePatterns:[]}}});
    const pulls=[5,6].map(number=>({number,title:prefix+'fix(io): '+subject+' 변경 '+number,
      body:number===5?'Closes #42':prBody,merged_at:'2026-01-0'+(number-4)+'T03:00:00Z'}));
    const collectionContext={};
    const fetch=async url=>({ok:true,status:200,json:async()=>{
      if(url.includes('/pulls?')) return pulls;
      if(url.endsWith('/issues/42')) return {number:42,title:'지연 개선',body:issueBody};
      return [];
    }});
    const result=await collectAll(c,'2026-01-01T00:00:00Z','2026-01-03T00:00:00Z',{fetch,collectionContext});
    const rawContent=[header,'- PIM','  - Application',result['{{APP}}'],'- ETC',result['{{ETC}}']].join('\n');
    const snapshot={rawContent,sources:{git:collectionContext}};
    assert.ok(rawContent.includes(group?'  - '+group+'\n    - '+subject:'repo: 갱신 input'));
    assert.match(rawContent,/응답 지연/);
    assert.match(rawContent,/대기 시간/);
    const projection=projectTeamChanges(snapshot,c);
    const projected=annotateTeamChanges(rawContent,snapshot,c,projection);
    assert.doesNotMatch(projected,/대기 시간/);
    assert.match(projected,/임시 제한/);
    assert.match(projected,/응답 지연/);
    assert.match(projected,/변경 6 .*병합 시각.*실기 미검증/);
    const options={teamReport:true,standaloneMeasurementsOnly:true,knownPaths:[['PIM'],['ETC']]};
    const measured=opts=>buildFactCatalog(rawContent,[],opts).facts.filter(f=>f.type==='measurement_claim');
    assert.ok(measured(options).length);
    const retained=measured({...options,omittedLines:projection.omittedLines});
    assert.equal(retained.length,1);
    assert.match(retained[0].raw,/응답 지연/);
  });
});
