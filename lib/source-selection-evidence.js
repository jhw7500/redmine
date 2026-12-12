const fs = require('fs');
const path = require('path');
const { hashObject, sha256 } = require('./report-artifact');
const { assertSnapshotSecurityContract } = require('./report-snapshot');
const { annotateFactReferences, expandFactReferences } = require('./fact-references');
const { annotateSourceCoverageReferences,validateSourceCoverage } = require('./source-coverage');
const {TEAM_SUMMARY_PROFILE,isTeamSummaryRenderVersion,buildTeamSummaryRecords,
  renderTeamSummarySelection}=require('./team-summary-selection');
const {createFactContextProjection}=require('./fact-context-projection');
const {
  buildSourceRecords,
  depth3ThinGitIssues,
  fallbackDetailIssues,
  renderSourceSelection,
} = require('./source-selection');

function enforceSourceSelectionStatus(validation, method, {records, evidence, reportDepth} = {}) {
  if (method !== 'source_selection') return validation;
  const issues = validation.issues.map(issue => issue.code.startsWith('open_status_')
    ? {...issue, severity:'error'} : issue);
  if (issues.some(issue => issue.code.startsWith('open_status_'))) issues.push({
    severity:'error', code:'source_selection_status_unverified',
    message:'원문 선택 보고서의 열린 상태 검증은 경고 허용이나 수동 override로 우회할 수 없습니다.',
  });
  for (const check of validation.facts?.openIssueChecks || []) {
    if (check.asOf && !check.repos?.length) issues.push({
      severity:'error', code:'source_selection_status_unverified',
      message:'열린 상태를 확인한 저장소 근거가 없습니다.', line:check.line,
    });
  }
  if(records?.profile!==TEAM_SUMMARY_PROFILE) {
    issues.push(...fallbackDetailIssues(records, evidence, reportDepth));
    issues.push(...depth3ThinGitIssues(records, evidence, reportDepth));
  }
  return {...validation, issues, status:issues.some(issue=>issue.severity==='error') ? 'FAIL'
    : issues.some(issue=>issue.severity==='warning') ? 'WARNING' : 'PASS'};
}

function renderSourceSelectionEvidence(records, evidence, config, catalog) {
  const team=records.profile===TEAM_SUMMARY_PROFILE;
  if(team&&(evidence.profile!==TEAM_SUMMARY_PROFILE||!isTeamSummaryRenderVersion(records.renderVersion)
    ||evidence.renderVersion!==records.renderVersion)) {
    throw Object.assign(new Error('Team summary renderer profile mismatch'),{code:'source_selection_evidence_mismatch'});
  }
  return expandFactReferences((team?renderTeamSummarySelection:renderSourceSelection)(records, evidence.selection, {
    fallback:evidence.origin === 'deterministic_fallback',
    leaderHighlight:config?.reportFilter?.leaderHighlight || {},
    reportDepth:config?.env?.reportDepth,
    renderVersion:evidence.renderVersion,
  }), catalog);
}

function assertSourceSelectionEvidence({run, snapshot, generationState, annotatedContent, promptInput, validation, config}) {
  assertSnapshotSecurityContract(snapshot, config);
  const recordsPath = path.join(run.paths.runDir,'source-records.json');
  const selectionPath = path.join(run.paths.runDir,'source-selection.json');
  const owners = [run.state, generationState, promptInput];
  const enabled = owners.some(owner=>owner?.generationMethod === 'source_selection' || owner?.sourceRecordsHash)
    || fs.existsSync(recordsPath) || fs.existsSync(selectionPath);
  if (!enabled) return;
  const fail = message => { throw Object.assign(new Error(message), {code:'source_selection_evidence_mismatch'}); };
  try {
    if (owners.some(owner=>owner?.generationMethod !== 'source_selection')) fail('Source selection method ownership mismatch');
    const promptText = fs.readFileSync(run.paths.promptInputPath,'utf8');
    const rawAi = fs.readFileSync(run.paths.aiDraftPath,'utf8');
    for (const owner of [run.state,generationState]) {
      if (owner.promptInputHash !== sha256(promptText) || owner.rawAiDraftHash !== sha256(rawAi)) fail('Source selection AI/prompt evidence changed');
    }
    const stored = JSON.parse(fs.readFileSync(recordsPath,'utf8'));
    const selected = JSON.parse(fs.readFileSync(selectionPath,'utf8'));
    for (const attempt of selected.aiAttempts||[]) {
      if (!attempt.rawAiOutputFile) continue;
      if (path.basename(attempt.rawAiOutputFile)!==attempt.rawAiOutputFile
        || !/^draft\.ai\.attempt\.\d{3}\.annotated\.md$/.test(attempt.rawAiOutputFile)) {
        fail('Invalid provider attempt evidence path');
      }
      const output=fs.readFileSync(path.join(run.paths.runDir,attempt.rawAiOutputFile));
      if (sha256(output)!==attempt.rawAiOutputHash) fail('Provider attempt evidence changed');
    }
    const aiSource = annotateSourceCoverageReferences(annotateFactReferences(snapshot.rawContent,run.catalog),run.coverageCatalog);
    const profile=promptInput?.sourceSelectionProfile;
    if(profile!==undefined&&profile!==TEAM_SUMMARY_PROFILE) fail('Unknown source selection profile');
    if(owners.some(owner=>owner?.sourceSelectionProfile!==profile)) fail('Source selection profile ownership mismatch');
    const team=profile===TEAM_SUMMARY_PROFILE;
    const renderVersion=promptInput.summaryQualityProfile?.renderVersion;
    if(team&&(!isTeamSummaryRenderVersion(renderVersion)
      ||owners.some(owner=>owner.summaryQualityProfile?.renderVersion!==renderVersion))) {
      fail('Team summary renderer ownership mismatch');
    }
    const rebuilt = team?buildTeamSummaryRecords(snapshot,run.catalog,run.coverageCatalog,config,{renderVersion})
      :buildSourceRecords(snapshot,aiSource,run.coverageCatalog);
    if (hashObject(stored) !== hashObject(rebuilt)
      || owners.some(owner=>owner.sourceRecordsHash !== rebuilt.recordsHash)) fail('Source records do not match the sealed snapshot');
    const selectionHash = hashObject(selected);
    if ([run.state,generationState].some(owner=>owner.sourceSelectionHash !== selectionHash)
      || (validation && (validation.sourceSelectionHash !== selectionHash || validation.sourceRecordsHash !== rebuilt.recordsHash))) fail('Source selection hash mismatch');
    if (!['ai','deterministic_fallback'].includes(selected.origin)) fail('Unknown selection origin');
    const expected = renderSourceSelectionEvidence(rebuilt, selected, config, run.catalog);
    if (annotatedContent !== expected) fail('Rendered report no longer matches its source selection; generate a new run');
    const factContextProjection=team?createFactContextProjection(
      validateSourceCoverage(expected,run.coverageCatalog).cleanContent,
      {catalogHash:run.catalog.catalogHash,sourceRecordsHash:rebuilt.recordsHash,profile:TEAM_SUMMARY_PROFILE}
    ):undefined;
    return {records:rebuilt, evidence:selected, verdictProjection:expected,factContextProjection};
  } catch (error) {
    if (error.code === 'source_selection_evidence_mismatch') throw error;
    fail(`Source selection evidence unavailable or invalid: ${error.message}`);
  }
}

module.exports = {
  enforceSourceSelectionStatus,
  assertSourceSelectionEvidence,
  renderSourceSelectionEvidence,
};
