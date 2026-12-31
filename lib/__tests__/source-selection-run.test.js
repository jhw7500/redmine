const { test } = require('node:test');
require('./helpers/console-to-stderr');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupSnapshot, makeFakeClaude } = require('./helpers/report-run-fixture');
const { runGenerate, runGenerateV2, runRevalidate, assertV2PublishEvidence, assertPublishable, runUpdate } = require('../../index');
const { generateSourceSelection } = require('../source-selection-generation');
const { enforceSourceSelectionStatus } = require('../source-selection-evidence');
const { isPublishable } = require('../report-publishability');
const { validateReport } = require('../fact-validator');

const response = JSON.stringify({sections:[{id:'C0001',groups:[{theme:'stability',items:[{id:'R0001',highlight:true}]}]}]});
function setup(t, line = 'FPS 상한 30에서 60으로 변경') {
  const fixture = setupSnapshot(t, {
    rawContent:`#### <span style="color:blue">조현우</span>\n- PIM\n  - Application\n    - 720p 모드에서만\n      - ${line}\n`,
    autoContent:{'{{APP}}':'- updated'}, categories:{app:{parent:'PIM',label:'Application',templateKey:'APP'}},
  });
  Object.assign(fixture.config.env, {aiSummarize:true,aiGenerationMethod:'source_selection',sourceSelectionFallback:true});
  fixture.config.reportFilter.leaderHighlight = {enabled:true,maxLines:10};
  fixture.config.env.claudeCli = makeFakeClaude(fixture, response);
  return fixture;
}
function evidenceArgs(fixture, result) {
  return {state:JSON.parse(fs.readFileSync(result.generationStatePath)),reportContent:fs.readFileSync(result.reportPath,'utf8'),snapshot:result.snapshot,meetingDate:fixture.meetingDate,config:fixture.config};
}

test('disabled AI rejects source selection before state writes or provider calls', async t => {
  for (const generate of [runGenerate,runGenerateV2]) {
    const f = setup(t);
    f.config.env.aiSummarize = false;
    const originalFiles = fs.readdirSync(f.dir).sort();
    await assert.rejects(generate(f.config,f.meetingDate),{code:'AI_SELECTION_REQUIRES_AI'});
    assert.deepEqual(fs.readdirSync(f.dir).sort(),originalFiles);
    assert.equal(fs.readFileSync(f.callsPath,'utf8'),'0');
  }
  await assert.rejects(generateSourceSelection({}, {env:{aiSummarize:false}}, new Date(), {}),{code:'AI_SELECTION_REQUIRES_AI'});
});

test('source selection generates a publishable source-bound report with one AI call', async t => {
  const f = setup(t);
  const result = await runGenerateV2(f.config, f.meetingDate);
  assert.notEqual(result.validation.status,'FAIL');
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'1');
  const args = evidenceArgs(f,result);
  assert.match(args.reportContent,/720p 모드에서만/);
  assert.match(args.reportContent,/FPS 상한 30에서 60으로 변경/);
  assert.equal(args.state.generationMethod,'source_selection');
  assert.equal(assertV2PublishEvidence(args).validation.publishable,true);
  const {replaySnapshot} = require('../../scripts/replay-source-selection');
  const replay = replaySnapshot({snapshotPath:f.snapshotPath,draftPath:result.runPaths.workingDraftPath,categories:f.config.categories});
  assert.notEqual(replay.summary.previousDraft.status,'FAIL');
});

test('offline replay checks a stored selection draft against its own selection', async t => {
  const {replaySnapshot} = require('../../scripts/replay-source-selection');
  const f = setup(t,'FPS 상한을 60으로 변경\n        ↳ 검증: `node --test` 34/34 PASS');
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.equal(result.validation.publishable,true);
  const draftPath = result.runPaths.workingDraftPath;
  const args = {snapshotPath:f.snapshotPath,draftPath,categories:f.config.categories};
  const stored = JSON.parse(fs.readFileSync(path.join(path.dirname(draftPath),'validation.001.json'),'utf8'));
  assert.equal(replaySnapshot(args).summary.previousDraft.status,stored.status);

  // An edited verdict line no longer matches the stored selection.
  const draft = fs.readFileSync(draftPath,'utf8');
  const edited = path.join(path.dirname(draftPath),'edited.md');
  fs.writeFileSync(edited,draft.replace('검증:','재검증:'));
  assert.ok(replaySnapshot({...args,draftPath:edited}).summary.previousDraft.errors.verdict_context_mismatch);

  const selectionPath = path.join(path.dirname(draftPath),'source-selection.json');
  const selection = JSON.parse(fs.readFileSync(selectionPath,'utf8'));
  selection.selection.sections[0].groups[0].theme = 'delivery';
  fs.chmodSync(selectionPath,0o600);
  fs.writeFileSync(selectionPath,JSON.stringify(selection));
  assert.throws(()=>replaySnapshot(args),/source selection does not match/i);
});

test('disabled or missing highlight configuration cannot publish an AI highlight', async t => {
  for (const policy of [undefined,{enabled:false,maxLines:0}]) {
    const f = setup(t);
    f.config.reportFilter.leaderHighlight = policy;
    const result = await runGenerateV2(f.config,f.meetingDate);
    const args = evidenceArgs(f,result);
    assert.match(args.reportContent,/원문 기반 대체 보고서/);
    assert.doesNotMatch(args.reportContent,/<u>/);
    assert.equal(fs.readFileSync(f.callsPath,'utf8'),'2');
    assertV2PublishEvidence(args);
  }
});

test('highlight limits apply during generation and are rechecked before publishing', async t => {
  const f = setup(t);
  const rawContent = '#### <span style="color:blue">조현우</span>\n- PIM\n  - Application\n    - 첫 항목\n    - 둘째 항목\n';
  const {sealSnapshot,writeJsonAtomic} = require('../report-artifact');
  writeJsonAtomic(f.snapshotPath,sealSnapshot({...f.snapshot,rawContent}));
  const selected = {sections:[{id:'C0001',groups:[{theme:'stability',items:[
    {id:'R0001',highlight:true},{id:'R0002',highlight:true},
  ]}]}]};
  f.config.env.claudeCli = makeFakeClaude(f,JSON.stringify(selected));
  f.config.reportFilter.leaderHighlight.maxLines = 1;
  const fallback = await runGenerateV2(f.config,f.meetingDate);
  assert.match(fs.readFileSync(fallback.reportPath,'utf8'),/원문 기반 대체 보고서/);
  assert.doesNotMatch(fs.readFileSync(fallback.reportPath,'utf8'),/<u>/);
  f.config.reportFilter.leaderHighlight.maxLines = 2;
  const accepted = await runGenerateV2(f.config,f.meetingDate);
  const args = evidenceArgs(f,accepted);
  assert.equal((args.reportContent.match(/<u>/g)||[]).length,2);
  assertV2PublishEvidence(args);
  f.config.reportFilter.leaderHighlight.maxLines = 1;
  assert.throws(()=>assertV2PublishEvidence(args),{code:'source_selection_evidence_mismatch'});
  f.config.reportFilter.leaderHighlight = {enabled:false,maxLines:0};
  assert.throws(()=>assertV2PublishEvidence(args),{code:'source_selection_evidence_mismatch'});
});

// Answers each call with the next output; a null output exits like an unauthenticated CLI.
function makeSequenceClaude(f, outputs) {
  const file = path.join(f.dir,'fake-claude-sequence.js');
  fs.writeFileSync(file,`#!${process.execPath}
const fs = require('node:fs');
fs.readFileSync(0);
const calls = Number(fs.readFileSync(${JSON.stringify(f.callsPath)},'utf8'));
fs.writeFileSync(${JSON.stringify(f.callsPath)},String(calls+1));
const output = ${JSON.stringify(outputs)}[calls];
if (output === null) { process.stdout.write('partial'); process.stderr.write('authentication required'); process.exitCode = 1; }
else process.stdout.write(output);
`,{mode:0o755});
  return file;
}
const attemptSummary = evidence => evidence.aiAttempts.map(({provider,status,errorCode})=>[provider,status,errorCode]);

test('an invalid selection is requested once more and the valid answer is used', async t => {
  const f = setup(t); f.config.env.claudeCli = makeSequenceClaude(f,['{"invented":"text"}',response]);
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.equal(result.validation.publishable,true);
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'2');
  assert.doesNotMatch(fs.readFileSync(result.reportPath,'utf8'),/원문 기반 대체 보고서/);
  const evidence = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
  assert.equal(evidence.origin,'ai');
  assert.equal(evidence.errorCode,null);
  assert.deepEqual(attemptSummary(evidence),[['claude','failed','SOURCE_SELECTION_INVALID'],['claude','complete',null]]);
  assert.equal(evidence.aiAttempts[0].errorReason,'Expected sections only');
  assert.equal(fs.readFileSync(result.runPaths.aiDraftPath,'utf8'),response);
  const rejected = path.join(result.runPaths.runDir,evidence.aiAttempts[0].rawAiOutputFile);
  assert.equal(fs.readFileSync(rejected,'utf8'),'{"invented":"text"}');
  assertV2PublishEvidence(evidenceArgs(f,result));
  fs.appendFileSync(rejected,'tampered');
  assert.throws(()=>assertV2PublishEvidence(evidenceArgs(f,result)),{code:'source_selection_evidence_mismatch'});
});

test('a failed second request keeps the deterministic fallback of the first answer', async t => {
  const f = setup(t); f.config.env.claudeCli = makeSequenceClaude(f,['{"invented":"text"}',null]);
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.notEqual(result.validation.status,'FAIL');
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'2');
  const evidence = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
  assert.equal(evidence.origin,'deterministic_fallback');
  assert.equal(evidence.errorCode,'SOURCE_SELECTION_INVALID');
  assert.deepEqual(attemptSummary(evidence),[['claude','failed','SOURCE_SELECTION_INVALID'],['claude','failed','AI_AUTH']]);
  assert.equal(fs.readFileSync(result.runPaths.aiDraftPath,'utf8'),'{"invented":"text"}');
  assert.equal(fs.readFileSync(path.join(result.runPaths.runDir,evidence.aiAttempts[1].rawAiOutputFile),'utf8'),'partial');
  assertV2PublishEvidence(evidenceArgs(f,result));
});

test('after a quota fallback the second request goes to the provider that answered', async t => {
  const f = setup(t);
  const codex = path.join(f.dir,'fake-codex-quota.js');
  fs.writeFileSync(codex,`#!${process.execPath}\nprocess.stdin.resume(); process.stderr.write('weekly usage limit reached'); process.exitCode=1;\n`,{mode:0o755});
  Object.assign(f.config.env,{aiProvider:'codex',aiModel:'gpt-6.2-sol',codexCli:codex,
    aiQuotaFallbackProvider:'claude',aiQuotaFallbackModel:'opus',claudeCli:makeSequenceClaude(f,['{}',response])});
  const result = await runGenerateV2(f.config,f.meetingDate);
  const evidence = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
  assert.equal(evidence.origin,'ai');
  assert.equal(evidence.aiProvider,'claude');
  assert.deepEqual(attemptSummary(evidence),[
    ['codex','failed','AI_QUOTA'],['claude','failed','SOURCE_SELECTION_INVALID'],['claude','complete',null]]);
  assertV2PublishEvidence(evidenceArgs(f,result));
});

test('two invalid selections use a labelled deterministic fallback', async t => {
  const f = setup(t); f.config.env.claudeCli = makeFakeClaude(f,'{"invented":"text"}');
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.notEqual(result.validation.status,'FAIL');
  assert.match(fs.readFileSync(result.reportPath,'utf8'),/원문 기반 대체 보고서/);
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'2');
  const chosen = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
  assert.equal(chosen.origin,'deterministic_fallback');
  assert.equal(chosen.errorCode,'SOURCE_SELECTION_INVALID');
  assert.equal(fs.readFileSync(result.runPaths.aiDraftPath,'utf8').trim(),'{"invented":"text"}');
});

test('Codex quota retries once with the configured provider and records the actual model', async t => {
  const f=setup(t);
  const codex=path.join(f.dir,'fake-codex-quota.js');
  fs.writeFileSync(codex,`#!/usr/bin/env node\nprocess.stdin.resume(); process.stdout.write('partial codex output'); process.stderr.write('weekly usage limit reached'); process.exitCode=1;\n`,{mode:0o755});
  f.config.env.aiProvider='codex';
  f.config.env.aiModel='gpt-6.2-sol';
  f.config.env.codexCli=codex;
  f.config.env.aiQuotaFallbackProvider='claude';
  f.config.env.aiQuotaFallbackModel='opus';
  const result=await runGenerateV2(f.config,f.meetingDate);
  const evidence=JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
  const promptInput=JSON.parse(fs.readFileSync(result.runPaths.promptInputPath));
  assert.equal(evidence.origin,'ai');
  assert.equal(evidence.aiProvider,'claude');
  assert.equal(evidence.aiModel,'opus');
  assert.deepEqual(evidence.aiAttempts.map(({provider,model,status,errorCode})=>({provider,model,status,errorCode})),[
    {provider:'codex',model:'gpt-6.2-sol',status:'failed',errorCode:'AI_QUOTA'},
    {provider:'claude',model:'opus',status:'complete',errorCode:null},
  ]);
  assert.deepEqual(promptInput.quotaFallback,{provider:'claude',model:'opus'});
  assert.equal(assertV2PublishEvidence(evidenceArgs(f,result)).generationProvider,'claude');
  const failedAttempt=path.join(result.runPaths.runDir,evidence.aiAttempts[0].rawAiOutputFile);
  assert.equal(fs.readFileSync(failedAttempt,'utf8'),'partial codex output');
  fs.appendFileSync(failedAttempt,'tampered');
  assert.throws(()=>assertV2PublishEvidence(evidenceArgs(f,result)),{code:'source_selection_evidence_mismatch'});
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'1');
});

test('a retired Codex model retries once with the configured provider, and only when one is configured', async t => {
  for (const fallback of ['claude',null]) {
    const f=setup(t);
    const codex=path.join(f.dir,'fake-codex-retired.js');
    fs.writeFileSync(codex,`#!/usr/bin/env node\nprocess.stdin.resume(); process.stderr.write("ERROR: The 'gpt-9-retired' model is not supported when using Codex with a ChatGPT account."); process.exitCode=1;\n`,{mode:0o755});
    Object.assign(f.config.env,{aiProvider:'codex',aiModel:'gpt-9-retired',codexCli:codex,
      aiQuotaFallbackProvider:fallback,aiQuotaFallbackModel:fallback?'opus':null});
    const result=await runGenerateV2(f.config,f.meetingDate);
    const evidence=JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
    if (fallback) {
      assert.equal(evidence.origin,'ai');
      assert.deepEqual([evidence.aiProvider,evidence.aiModel],['claude','opus']);
      assert.deepEqual(attemptSummary(evidence),[['codex','failed','AI_MODEL_UNAVAILABLE'],['claude','complete',null]]);
      assertV2PublishEvidence(evidenceArgs(f,result));
      assert.equal(fs.readFileSync(f.callsPath,'utf8'),'1');
    } else {
      assert.equal(evidence.origin,'deterministic_fallback');
      assert.equal(evidence.errorCode,'AI_MODEL_UNAVAILABLE');
      assert.equal(fs.readFileSync(f.callsPath,'utf8'),'0');
    }
  }
});

test('non-quota failures and explicit provider runs do not use the quota retry', async t => {
  for (const [failure,fallback] of [['authentication required','claude'],['weekly usage limit reached',null]]) {
    const f=setup(t);
    const codex=path.join(f.dir,'fake-codex-failure.js');
    fs.writeFileSync(codex,`#!/usr/bin/env node\nprocess.stdin.resume(); process.stderr.write(${JSON.stringify(failure)}); process.exitCode=1;\n`,{mode:0o755});
    Object.assign(f.config.env,{aiProvider:'codex',aiModel:'gpt-6.2-sol',codexCli:codex,
      aiQuotaFallbackProvider:fallback,aiQuotaFallbackModel:fallback?'opus':null});
    if (fallback) {
      await assert.rejects(runGenerateV2(f.config,f.meetingDate),{code:'AI_AUTH'});
      assert.equal(fs.readFileSync(f.callsPath,'utf8'),'0');
      continue;
    }
    const result=await runGenerateV2(f.config,f.meetingDate);
    const evidence=JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
    assert.equal(evidence.origin,'deterministic_fallback');
    assert.equal(evidence.errorCode,'AI_QUOTA');
    assert.equal(evidence.aiAttempts.length,0);
    assert.equal(fs.readFileSync(f.callsPath,'utf8'),'0');
  }
});

test('a terminal retry failure binds the first quota attempt evidence to both failure states', async t => {
  const f=setup(t);
  const codex=path.join(f.dir,'fake-codex-quota.js');
  fs.writeFileSync(codex,`#!/usr/bin/env node\nprocess.stdin.resume(); process.stdout.write('partial codex output'); process.stderr.write('weekly usage limit reached'); process.exitCode=1;\n`,{mode:0o755});
  const claude=makeFakeClaude(f,'partial claude output');
  fs.appendFileSync(claude,"\nprocess.stderr.write('authentication required'); process.exitCode=1;\n");
  Object.assign(f.config.env,{aiProvider:'codex',aiModel:'gpt-6.2-sol',codexCli:codex,claudeCli:claude,
    aiQuotaFallbackProvider:'claude',aiQuotaFallbackModel:'opus'});

  let failure;
  try {
    await runGenerateV2(f.config,f.meetingDate);
  } catch (error) {
    failure=error;
  }
  assert.equal(failure?.code,'AI_AUTH');
  const generationState=JSON.parse(fs.readFileSync(failure.generationFailure.generationStatePath));
  const runState=JSON.parse(fs.readFileSync(failure.generationFailure.runPaths.statePath));
  assert.deepEqual(runState.aiAttempts,generationState.aiAttempts);
  assert.deepEqual(runState.aiAttempts.map(({provider,model,status,errorCode})=>
    ({provider,model,status,errorCode})),[
    {provider:'codex',model:'gpt-6.2-sol',status:'failed',errorCode:'AI_QUOTA'},
    {provider:'claude',model:'opus',status:'failed',errorCode:'AI_AUTH'},
  ]);
  const first=runState.aiAttempts[0];
  assert.match(first.rawAiOutputHash,/^[0-9a-f]{64}$/);
  assert.equal(fs.readFileSync(path.join(failure.generationFailure.runPaths.runDir,first.rawAiOutputFile),'utf8'),
    'partial codex output');
  assert.equal(fs.existsSync(path.join(failure.generationFailure.runPaths.runDir,'source-selection.json')),false);
});

test('a full team selection missing a required result falls back before rendering', async t => {
  const f = setup(t);
  Object.assign(f.config.env, { reportDepth: 3, reportAudience: 'team', sourceSelectionProfile: 'team_summary_v1' });
  const { TEAM_SUMMARY_RENDER_VERSION } = require('../team-summary-selection');
  const ordinary = Array.from({ length: 5 }, (_, n) => ({
    id: 'R000' + (n + 1), sectionId: 'C0001', conflictingIds: [], releaseNote: true,
    projection: [{ depth: 0, text: '기본 동작 변경 ' + (n + 1) }],
  }));
  const queue = {
    id: 'R0006', sectionId: 'C0001', conflictingIds: [], releaseNote: true, queueChange: true,
    projection: [{ depth: 0, text: '송신 큐가 1000 에서 100 패킷으로 줄어든다.' }],
  };
  const records = {
    profile: 'team_summary_v1', renderVersion: TEAM_SUMMARY_RENDER_VERSION, heading: '#### 조현우',
    sections: [{ id: 'C0001', path: ['PIM'], headings: ['PIM'] }], records: [...ordinary, queue],
  };
  const output = JSON.stringify({ sections: [{ id: 'C0001', groups: [{
    theme: 'delivery', items: ordinary.map(({ id }) => ({ id, highlight: false })),
  }] }] });
  f.config.env.claudeCli = makeFakeClaude(f, output);
  const result = await generateSourceSelection(records, f.config, f.meetingDate,
    { prompt: '근거를 선택한다', onRawAiOutput: () => {} });
  assert.equal(result.evidence.origin, 'deterministic_fallback');
  assert.match(result.evidence.errorReason, /Missing required summary evidence \(queue\)/);
  assert.match(result.content, /1000 에서 100 패킷/);
  assert.equal(fs.readFileSync(f.callsPath, 'utf8'), '1');
});

test('selection fallback records why the parser rejected the selection', async t => {
  const f = setup(t); f.config.env.claudeCli = makeFakeClaude(f,'{"invented":"text"}');
  const result = await runGenerateV2(f.config,f.meetingDate);
  const chosen = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
  assert.equal(chosen.errorCode,'SOURCE_SELECTION_INVALID');
  assert.equal(chosen.errorReason,'Expected sections only');
});

test('selection fallback is configurable and does not hide unsupported scope or input limits', async t => {
  const f = setup(t); f.config.env.claudeCli = makeFakeClaude(f,'{}');
  f.config.env.sourceSelectionFallback = false;
  await assert.rejects(runGenerateV2(f.config,f.meetingDate),{code:'SOURCE_SELECTION_INVALID'});
  assert.equal(fs.existsSync(f.reportPath),false);
  f.config.env.sourceSelectionFallback = true;
  f.config.env.aiGenerationScope = 'project';
  await assert.rejects(runGenerateV2(f.config,f.meetingDate),{code:'AI_SELECTION_SCOPE'});
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'1');
  f.config.env.aiGenerationScope = 'whole'; f.config.env.aiMaxInputChars = 1;
  await assert.rejects(runGenerateV2(f.config,f.meetingDate),{code:'AI_INPUT_LIMIT'});
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'1');
});

test('an input over the limit is shortened for the AI while the report keeps the detail lines', async t => {
  const f = setup(t,'FPS 상한 30에서 60으로 변경\n        ↳ 변경: 협상 단계에서 상한 값을 다시 읽는다');
  const promptLength = result => JSON.parse(fs.readFileSync(result.runPaths.promptInputPath,'utf8')).promptLength;
  const full = promptLength(await runGenerateV2(f.config,f.meetingDate));
  f.config.env.aiMaxInputChars = full-1;
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'2');
  assert.ok(promptLength(result) < full);
  assert.equal(result.validation.publishable,true);
  assert.match(fs.readFileSync(result.reportPath,'utf8'),/↳ 변경: 협상 단계에서 상한 값을 다시 읽는다/);
});

test('AI launch failure preserves explicit failure evidence and renders source fallback', async t => {
  const f = setup(t); f.config.env.claudeCli = path.join(f.dir,'missing-cli');
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.notEqual(result.validation.status,'FAIL');
  const chosen = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
  assert.equal(chosen.errorCode,'AI_SPAWN');
  assert.equal(chosen.aiResponseReceived,false);
  assert.equal(fs.readFileSync(result.runPaths.aiDraftPath,'utf8'),'');
  assertV2PublishEvidence(evidenceArgs(f,result));
});

test('source selection preserves untrimmed stdout on success and partial stdout on provider failure', async t => {
  for (const exitCode of [0,1]) {
    const f = setup(t);
    const raw = exitCode ? '  partial JSON from provider\n' : ` \n${response}\n\n`;
    f.config.env.claudeCli = makeFakeClaude(f,raw);
    if (exitCode) fs.appendFileSync(f.config.env.claudeCli,'\nprocess.exitCode = 1;\n');
    const result = await runGenerateV2(f.config,f.meetingDate);
    assert.equal(fs.readFileSync(result.runPaths.aiDraftPath,'utf8'),raw);
    const chosen = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
    assert.equal(chosen.aiResponseReceived,true);
    assert.equal(chosen.errorCode,exitCode ? 'AI_EXIT' : null);
    assertV2PublishEvidence(evidenceArgs(f,result));
  }
});

test('publish evidence rejects altered selection artifacts and metadata downgrade', async t => {
  const f = setup(t); const result = await runGenerateV2(f.config,f.meetingDate);
  const selectionPath = path.join(result.runPaths.runDir,'source-selection.json');
  const original = fs.readFileSync(selectionPath,'utf8');
  fs.writeFileSync(selectionPath,original.replace('true','false'));
  assert.throws(()=>assertV2PublishEvidence(evidenceArgs(f,result)),{code:'source_selection_evidence_mismatch'});
  fs.writeFileSync(selectionPath,original);
  const global = JSON.parse(fs.readFileSync(result.generationStatePath));
  delete global.generationMethod;
  fs.writeFileSync(result.generationStatePath,JSON.stringify(global));
  assert.throws(()=>assertV2PublishEvidence(evidenceArgs(f,result)),{code:'source_selection_evidence_mismatch'});
});

test('raw response artifacts preserve split UTF-8 bytes on successful and failed exits', async t => {
  for (const exitCode of [0,1]) {
    const f = setup(t);
    f.config.env.claudeCli = makeFakeClaude(f,'');
    fs.appendFileSync(f.config.env.claudeCli,[
      'const bytes = Buffer.from("가나다");',
      'process.stdout.write(bytes.subarray(0,1));',
      `setTimeout(() => { process.stdout.write(bytes.subarray(1)); process.exitCode = ${exitCode}; }, 50);`,
    ].join('\n'));
    const result = await runGenerateV2(f.config,f.meetingDate);
    assert.deepEqual(fs.readFileSync(result.runPaths.aiDraftPath),Buffer.from('가나다'));
    const selected = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json')));
    assert.equal(selected.errorCode,exitCode ? 'AI_EXIT' : 'SOURCE_SELECTION_INVALID');
  }
});

test('an undated hold can be replaced by unused evidence from the same section', async t => {
  for (const reportDepth of [2, 3]) {
    const f = setup(t);
    const {sealSnapshot,writeJsonAtomic} = require('../report-artifact');
    const hold = '무선 채널 확장 연결 실패, 업체 문의 보류';
    const replacement = '채널 폭을 낮춰 연결 성공 확인';
    const lines = [f.config.env.sectionHeader, '- PIM', '  - Application',
      `    - [Notion] ${hold}`,
      ...Array.from({length:8},(_,index)=>`    - [Notion] 시험 기록 ${index+1}`),
      `    - [Notion] ${replacement}`, ''];
    writeJsonAtomic(f.snapshotPath,sealSnapshot({...f.snapshot,rawContent:lines.join('\n')}));
    f.config.env.reportDepth = reportDepth;
    const groups = ['verification','stability','implementation'].map((theme, group)=>({
      theme, items:Array.from({length:3},(_,index)=>{
        const n = group*3+index+1;
        return {id:`R${String(n).padStart(4,'0')}`,highlight:n===1};
      }),
    }));
    const raw = JSON.stringify({sections:[{id:'C0001',groups}]});
    f.config.env.claudeCli = makeFakeClaude(f,raw);

    const result = await runGenerateV2(f.config,f.meetingDate);
    assert.equal(result.validation.publishable,true);
    assert.equal(fs.readFileSync(f.callsPath,'utf8'),'1');
    assert.equal(fs.readFileSync(result.runPaths.aiDraftPath,'utf8'),raw);
    const evidence = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json'),'utf8'));
    assert.deepEqual(evidence.selection.sections[0].groups[0].items,[
      {id:'R0010',highlight:false},{id:'R0002',highlight:false},{id:'R0003',highlight:false},
    ]);
    assert.ok(result.snapshot.rawContent.includes(hold));
    const args = evidenceArgs(f,result);
    assert.ok(args.reportContent.includes(replacement));
    assert.ok(!args.reportContent.includes(hold));
    assertV2PublishEvidence(args);
  }
});

test('generation keeps a CHANGELOG queue change the AI selection omitted', async t => {
  for (const reportDepth of [2, 3]) {
    const f = setup(t);
    const {sealSnapshot,writeJsonAtomic} = require('../report-artifact');
    const queue = 'CHANGELOG 2.0.1 · 변경 — 송신 큐 길이가 1000 패킷에서 100 패킷으로 줄어든다';
    const lines = [f.config.env.sectionHeader, '- PIM', '  - Application',
      ...Array.from({length:9},(_,index)=>`    - [Notion] 시험 기록 ${index+1}`),
      `    - ${queue}`, ''];
    writeJsonAtomic(f.snapshotPath,sealSnapshot({...f.snapshot,rawContent:lines.join('\n')}));
    f.config.env.reportDepth = reportDepth;
    const groups = ['verification','stability','implementation'].map((theme, group)=>({
      theme, items:Array.from({length:3},(_,index)=>({id:`R${String(group*3+index+1).padStart(4,'0')}`,highlight:false})),
    }));
    const raw = JSON.stringify({sections:[{id:'C0001',groups}]});
    f.config.env.claudeCli = makeFakeClaude(f,raw);

    const result = await runGenerateV2(f.config,f.meetingDate);
    assert.equal(fs.readFileSync(f.callsPath,'utf8'),'1');
    assert.equal(fs.readFileSync(result.runPaths.aiDraftPath,'utf8'),raw);
    const evidence = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json'),'utf8'));
    assert.equal(evidence.origin,'ai');
    const ids = evidence.selection.sections[0].groups.flatMap(group => group.items.map(item => item.id));
    assert.ok(ids.includes('R0010'), `queue record R0010 missing from ${ids}`);
    const args = evidenceArgs(f,result);
    assert.ok(args.reportContent.includes(queue));
  }
});

test('generation keeps CPU comparison evidence the AI selection omitted', async t => {
  const f = setup(t);
  const {sealSnapshot,writeJsonAtomic} = require('../report-artifact');
  const cpu = '영상 CPU 실측 · 보드 전체 4코어 기준, 가상 시험 12% 에서 7% 로 비교';
  const lines = [f.config.env.sectionHeader, '- PIM', '  - Application',
    ...Array.from({length:9},(_,index)=>`    - [Notion] 시험 기록 ${index+1}`),
    '    - [Notion] 성능 비교 기록', `      ↳ 출처 요약: ${cpu}`, ''];
  writeJsonAtomic(f.snapshotPath,sealSnapshot({...f.snapshot,rawContent:lines.join('\n')}));
  f.config.env.reportDepth = 2;
  const groups = ['verification','stability','implementation'].map((theme, group)=>({
    theme, items:Array.from({length:3},(_,index)=>({id:`R${String(group*3+index+1).padStart(4,'0')}`,highlight:false})),
  }));
  f.config.env.claudeCli = makeFakeClaude(f,JSON.stringify({sections:[{id:'C0001',groups}]}));

  const result = await runGenerateV2(f.config,f.meetingDate);
  const evidence = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json'),'utf8'));
  assert.equal(evidence.origin,'ai');
  const ids = evidence.selection.sections[0].groups.flatMap(group => group.items.map(item => item.id));
  assert.ok(ids.includes('R0010'), `CPU record R0010 missing from ${ids}`);
  assert.ok(evidenceArgs(f,result).reportContent.includes(cpu));
});

const retentionCpu = '영상 CPU 실측 · 보드 전체 4코어 기준, 가상 시험 12% 에서 7% 로 비교';
const retentionQueue = 'CHANGELOG 2.0.1 · 변경 — 송신 큐 길이가 1000 패킷에서 100 패킷으로 줄어든다';
const retentionHold = '가상 장비 연동 보류';
// Nine plain records (R0001-R0009), then CPU or queue records (R0010, R0011).
// The AI selects the record numbers in `ai` (default: the nine plain records);
// `ai: null` sends an invalid response so the deterministic fallback selects.
async function runRetention(t, reportDepth, record, {ai = [1, 2, 3, 4, 5, 6, 7, 8, 9]} = {}) {
  const f = setup(t);
  const {sealSnapshot,writeJsonAtomic} = require('../report-artifact');
  const lines = [f.config.env.sectionHeader, '- PIM', '  - Application',
    ...Array.from({length:9},(_,index)=>`    - [Notion] 시험 기록 ${index+1}`), ...record, ''];
  writeJsonAtomic(f.snapshotPath,sealSnapshot({...f.snapshot,rawContent:lines.join('\n')}));
  f.config.env.reportDepth = reportDepth;
  const groups = ['verification','stability','implementation'].map((theme, group)=>({
    theme, items:(ai || []).slice(group*3, group*3+3).map(n=>({id:`R${String(n).padStart(4,'0')}`,highlight:false})),
  }));
  f.config.env.claudeCli = makeFakeClaude(f,ai ? JSON.stringify({sections:[{id:'C0001',groups}]}) : 'not json');
  const result = await runGenerateV2(f.config,f.meetingDate);
  const evidence = JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,'source-selection.json'),'utf8'));
  assert.equal(evidence.origin, ai ? 'ai' : 'deterministic_fallback');
  return {f, result, ids:evidence.selection.sections[0].groups.flatMap(group => group.items.map(item => item.id))};
}

test('generation does not inject CPU or queue records with an undated hold and stays publishable', async t => {
  for (const [kind, record] of [
    ['cpu', ['    - [Notion] 성능 비교 기록', `      ↳ 출처 요약: ${retentionHold}`, `      ↳ 출처 요약: ${retentionCpu}`]],
    ['queue', [`    - ${retentionQueue}`, `      ↳ ${retentionHold}`]],
  ]) {
    for (const reportDepth of [2, 3]) {
      const label = `${kind} depth=${reportDepth}`;
      const {f, result, ids} = await runRetention(t, reportDepth, record);
      assert.ok(result.snapshot.rawContent.includes(retentionHold), label);
      assert.deepEqual(ids, Array.from({length:9},(_,index)=>`R${String(index+1).padStart(4,'0')}`), label);
      assert.equal(result.validation.publishable, true, label);
      assert.notEqual(result.validation.status, 'FAIL', label);
      assert.ok(!result.validation.issues.some(issue => issue.code === 'open_status_without_as_of'), label);
      const args = evidenceArgs(f,result);
      assert.ok(!args.reportContent.includes(retentionHold), label);
      assertV2PublishEvidence(args);
    }
  }
});

test('generation still keeps CPU and queue records without an undated hold at depth 2 and 3', async t => {
  for (const [kind, record, text] of [
    ['cpu', ['    - [Notion] 성능 비교 기록', `      ↳ 출처 요약: ${retentionCpu}`], retentionCpu],
    ['queue', [`    - ${retentionQueue}`], retentionQueue],
  ]) {
    for (const reportDepth of [2, 3]) {
      const label = `${kind} depth=${reportDepth}`;
      const {f, result, ids} = await runRetention(t, reportDepth, record);
      assert.ok(ids.includes('R0010'), `${label}: R0010 missing from ${ids}`);
      assert.ok(evidenceArgs(f,result).reportContent.includes(text), label);
    }
  }
});

const undatedCpuRecord = ['    - [Notion] 성능 비교 기록', `      ↳ 출처 요약: ${retentionHold}`, `      ↳ 출처 요약: ${retentionCpu}`];
const undatedQueueRecord = [`    - ${retentionQueue}`, `      ↳ ${retentionHold}`];
const cleanCpu = '영상 CPU 실측 · 보드 전체 4코어 기준, 가상 시험 15% 에서 9% 로 비교';
const cleanQueue = 'CHANGELOG 2.0.2 · 변경 — 수신 큐 길이가 800 패킷에서 200 패킷으로 줄어든다';
const cleanCpuRecord = ['    - [Notion] 성능 재측정 기록', `      ↳ 출처 요약: ${cleanCpu}`];
const cleanQueueRecord = [`    - ${cleanQueue}`];
function assertPublishableWithoutHold(f, result, label) {
  assert.equal(result.validation.publishable, true, label);
  assert.ok(!result.validation.issues.some(issue => issue.code === 'open_status_without_as_of'), label);
  const args = evidenceArgs(f,result);
  assert.ok(!args.reportContent.includes(retentionHold), label);
  assertV2PublishEvidence(args);
  return args;
}

test('fallback and AI selections trade an undated CPU or queue record for a clean one of the same kind', async t => {
  for (const [label, reportDepth, record, clean, ai] of [
    ['cpu depth=2 fallback', 2, [...undatedCpuRecord, ...cleanCpuRecord], cleanCpu, null],
    ['cpu depth=3 fallback', 3, [...undatedCpuRecord, ...cleanCpuRecord], cleanCpu, null],
    ['queue depth=3 fallback', 3, [...undatedQueueRecord, ...cleanQueueRecord], cleanQueue, null],
    ['cpu depth=2 AI selects the undated record', 2, [...undatedCpuRecord, ...cleanCpuRecord], cleanCpu, [10, 1, 2, 3, 4, 5, 6, 7, 8]],
  ]) {
    const {f, result, ids} = await runRetention(t, reportDepth, record, {ai});
    assert.ok(!ids.includes('R0010'), `${label}: undated R0010 still in ${ids}`);
    assert.ok(ids.includes('R0011'), `${label}: clean R0011 missing from ${ids}`);
    assert.ok(assertPublishableWithoutHold(f, result, label).reportContent.includes(clean), label);
  }
});

test('fallback drops an undated CPU or queue record when no clean record of its kind exists', async t => {
  for (const [label, reportDepth, record] of [
    ['cpu depth=2 fallback', 2, undatedCpuRecord],
    ['cpu depth=3 fallback', 3, undatedCpuRecord],
    ['queue depth=3 fallback', 3, undatedQueueRecord],
  ]) {
    const {f, result, ids} = await runRetention(t, reportDepth, record, {ai:null});
    assert.ok(!ids.includes('R0010'), `${label}: undated R0010 still in ${ids}`);
    assert.equal(ids.length, 9, label);
    assertPublishableWithoutHold(f, result, label);
  }
});

test('open status without verification stays blocked and revalidate cannot rewrite it away', async t => {
  const f = setup(t,'설치 보류');
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.equal(result.validation.status,'FAIL');
  assert.equal(fs.existsSync(result.reportPath),false);
  const generationState = JSON.parse(fs.readFileSync(result.generationStatePath));
  const rejectedPath = path.join(result.runPaths.runDir,generationState.latestRejectedReportPath);
  assert.equal(generationState.latestRejectedReportPath,'report.rejected.001.md');
  assert.equal(fs.existsSync(rejectedPath),true);
  assert.doesNotMatch(fs.readFileSync(rejectedPath,'utf8'),/\[\[(?:fact|source):/);
  assert.ok(result.validation.issues.some(issue=>issue.code==='open_status_without_as_of'));
  const working = fs.readFileSync(result.runPaths.workingDraftPath,'utf8');
  fs.writeFileSync(result.runPaths.workingDraftPath,working.replace('설치 보류','설치 완료'));
  f.config.env.runId = generationState.attemptId;
  await assert.rejects(runRevalidate(f.config,f.meetingDate),{code:'source_selection_evidence_mismatch'});
  await assert.rejects(runUpdate(f.config,f.meetingDate),/선행 생성 실패.*FAIL/);
});

test('as-of date alone cannot make unverified open status publishable in source selection', async t => {
  const f = setup(t,'drv.foo (2026-08-20 기준 보류)');
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.equal(result.validation.status,'FAIL');
  assert.ok(result.validation.issues.some(issue=>issue.code==='source_selection_status_unverified'));
});

test('source selection status verification cannot be bypassed with warn or override settings', () => {
  for (const code of ['open_status_resolution_evidence', 'open_status_pickaxe_unavailable']) {
    const validation = enforceSourceSelectionStatus({schemaVersion:2,status:'WARNING',
      issues:[{code,severity:'warning'}],facts:{openIssueChecks:[]}}, 'source_selection');
    for (const env of [{validationMode:'warn'}, {validationMode:'block',validationOverride:true}]) {
      assert.throws(()=>assertPublishable(validation,{env}),{code:'source_selection_status_unverified'});
    }
  }
});

test('an undated NXP inquiry hold remains blocked by date and latest-evidence gates', () => {
  const header = '#### <span style="color:blue">조현우</span>';
  const undated = validateReport(`${header}\n- NXP 문의 보류\n`, `${header}\n- NXP 문의 보류\n`, {
    sectionHeader: header,
    meetingDate: '2026-11-11',
    reportDepth: 3,
    repos: {},
  });
  const blockedUndated = enforceSourceSelectionStatus(undated, 'source_selection');
  assert.equal(blockedUndated.status, 'FAIL');
  assert.ok(blockedUndated.issues.some(issue => issue.code === 'open_status_without_as_of'));
  assert.ok(blockedUndated.issues.some(issue => issue.code === 'source_selection_status_unverified'));

  const datedLine = 'NXP 문의 (2026-11-11 기준 보류)';
  const dated = validateReport(`${header}\n- ${datedLine}\n`, `${header}\n- ${datedLine}\n`, {
    sectionHeader: header,
    meetingDate: '2026-11-11',
    reportDepth: 3,
    repos: {},
  });
  const blockedDated = enforceSourceSelectionStatus({...dated, schemaVersion: 2}, 'source_selection');
  assert.ok(blockedDated.issues.some(issue => issue.code === 'open_status_pickaxe_unavailable'));
  assert.ok(blockedDated.issues.some(issue => issue.code === 'source_selection_status_unverified'));
  for (const env of [{validationMode:'warn'}, {validationMode:'block',validationOverride:true}]) {
    assert.throws(() => assertPublishable(blockedDated, {env}), {code:'source_selection_status_unverified'});
  }
});

test('thin depth3 git evidence is visible as a non-blocking quality warning', () => {
  const records = {sections:[{id:'C0001',path:['PIM','Camera Driver']}],records:[{
    id:'R0001',sectionId:'C0001',sourceLine:4,text:'짧은 수정',annotatedText:'짧은 수정',context:[],continuations:[],
  }]};
  const evidence = {origin:'ai',selection:{sections:[{id:'C0001',groups:[{
    theme:'stability',items:[{id:'R0001',highlight:false}],
  }]}]}};
  const validation = enforceSourceSelectionStatus(
    {schemaVersion:2,status:'PASS',issues:[],facts:{openIssueChecks:[]}},
    'source_selection',
    {records,evidence,reportDepth:3}
  );

  assert.equal(validation.status,'WARNING');
  assert.ok(validation.issues.some(issue=>issue.code==='source_selection_git_detail_thin'));
  assert.equal(isPublishable(validation),true);
});

test('fallback detail overflow fails with source IDs and retains rejected reports through revalidation', async t => {
  const f = setup(t);
  const {sealSnapshot,writeJsonAtomic} = require('../report-artifact');
  const rawContent = ['#### <span style="color:blue">조현우</span>','- PIM','  - Application',
    ...Array.from({length:10},(_,i)=>[`    - [Notion] 상세 항목 ${i+1}`,'      ↳ 원인: 경계 조건 불일치'].join('\n')),''].join('\n');
  writeJsonAtomic(f.snapshotPath,sealSnapshot({...f.snapshot,rawContent}));
  f.config.env.claudeCli = makeFakeClaude(f,'{}');
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.equal(result.validation.status,'FAIL');
  assert.equal(result.validation.publishable,false);
  const issue = result.validation.issues.find(issue=>issue.code==='source_selection_detail_missing');
  assert.equal(issue?.id,'R0010');
  assert.equal(issue.sectionId,'C0001');
  assert.match(issue.message,/상세 항목 10/);
  assert.equal(fs.existsSync(result.reportPath),false);
  assert.match(fs.readFileSync(result.rejectedReportPath,'utf8'),/↳ 원인: 경계 조건 불일치/);
  assert.equal(fs.readFileSync(f.callsPath,'utf8'),'2');
  const original = fs.readFileSync(result.rejectedReportPath);
  const state = JSON.parse(fs.readFileSync(result.generationStatePath));
  f.config.env.runId = state.attemptId;
  f.config.env.validationMode = 'warn';
  f.config.env.validationOverride = true;
  const retried = await runRevalidate(f.config,f.meetingDate);
  assert.equal(retried.validation.status,'FAIL');
  assert.equal(retried.validation.publishable,false);
  assert.ok(retried.validation.issues.some(issue=>issue.code==='source_selection_detail_missing'));
  assert.match(retried.rejectedReportPath,/report\.rejected\.002\.md$/);
  assert.deepEqual(fs.readFileSync(result.rejectedReportPath),original);
  assert.deepEqual(fs.readFileSync(retried.rejectedReportPath),original);
  for (const env of [{validationMode:'warn'}, {validationMode:'block',validationOverride:true}]) {
    assert.throws(()=>assertPublishable(retried.validation,{env}),{code:'source_selection_detail_missing'});
  }
  await assert.rejects(runUpdate(f.config,f.meetingDate),/선행 생성 실패.*FAIL/);
});

test('publish rechecks detail coverage even for a hash-consistent historical WARNING fallback', async t => {
  const f = setup(t);
  const {sealSnapshot,writeJsonAtomic,hashObject,sha256} = require('../report-artifact');
  const {renderSourceSelection} = require('../source-selection');
  const {expandFactReferences} = require('../fact-references');
  const rawContent = ['#### <span style="color:blue">조현우</span>','- PIM','  - Application',
    ...Array.from({length:10},(_,i)=>[`    - [Notion] 상세 항목 ${i+1}`,'      ↳ 수정: 경계 통일'].join('\n')),''].join('\n');
  writeJsonAtomic(f.snapshotPath,sealSnapshot({...f.snapshot,rawContent}));
  const selection = {sections:[{id:'C0001',groups:['stability','verification','delivery'].map((theme,g)=>({
    theme,items:Array.from({length:3},(_,i)=>({id:`R${String(g*3+i+1).padStart(4,'0')}`,highlight:false})),
  }))}]};
  f.config.env.claudeCli = makeFakeClaude(f,JSON.stringify(selection));
  const result = await runGenerateV2(f.config,f.meetingDate);
  assert.equal(result.validation.status,'WARNING');
  assertV2PublishEvidence(evidenceArgs(f,result)); // Ordinary AI selection remains advisory.

  // Model a previously accepted fallback, including its exact rendered bytes and
  // all matching hashes. The new coverage gate, not a tamper check, must reject it.
  const read = name=>JSON.parse(fs.readFileSync(path.join(result.runPaths.runDir,name),'utf8'));
  const evidence = {...read('source-selection.json'),origin:'deterministic_fallback',errorCode:'SOURCE_SELECTION_INVALID'};
  const annotated = expandFactReferences(renderSourceSelection(read('source-records.json'),selection,{
    fallback:true,reportDepth:3,leaderHighlight:f.config.reportFilter.leaderHighlight,
  }),read('fact-catalog.json'));
  const {validateV2ReportContract} = require('../report-contract');
  const coverage = read('source-coverage.json');
  const clean = validateV2ReportContract(rawContent,annotated,read('fact-catalog.json'),coverage,{
    sectionHeader:f.config.env.sectionHeader,knownPaths:coverage.knownPaths,repos:{},reportDepth:3,
  }).cleanContent;
  const selectionHash = hashObject(evidence);
  fs.writeFileSync(path.join(result.runPaths.runDir,'source-selection.json'),JSON.stringify(evidence));
  fs.writeFileSync(result.runPaths.workingDraftPath,annotated);
  fs.writeFileSync(result.runPaths.cleanReportPath,clean);
  fs.writeFileSync(result.reportPath,clean);
  const state = JSON.parse(fs.readFileSync(result.generationStatePath));
  const validation = {...result.validation,sourceSelectionHash:selectionHash,
    annotatedDraftHash:sha256(annotated),cleanReportHash:sha256(clean)};
  const validationText = JSON.stringify(validation);
  fs.writeFileSync(path.join(result.runPaths.runDir,state.latestValidationPath),validationText);
  for (const file of [result.generationStatePath,result.runPaths.statePath]) {
    const owner = JSON.parse(fs.readFileSync(file));
    fs.writeFileSync(file,JSON.stringify({...owner,sourceSelectionHash:selectionHash,
      cleanReportHash:sha256(clean),latestValidationHash:sha256(validationText)}));
  }
  let requests = 0;
  const server = require('node:http').createServer((request,response) => {
    requests++;
    response.end('{}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  Object.assign(f.config.env,{baseUrl:`http://127.0.0.1:${server.address().port}`,
    apiKey:'test-key',autoApprove:true,projectId:'p',pageSuffix:'weekly'});
  for (const env of [{validationMode:'warn'}, {validationMode:'block',validationOverride:true}]) {
    Object.assign(f.config.env,env);
    assert.throws(()=>assertV2PublishEvidence(evidenceArgs(f,result)),{code:'source_selection_detail_missing'});
    await assert.rejects(runUpdate(f.config,f.meetingDate),{code:'source_selection_detail_missing'});
  }
  assert.equal(requests,0);
});
