const { aiSummarize, PROVIDER_SWITCH_CODES } = require('./publisher');
const { parseSourceSelection, buildFallbackSelection, postprocessSourceSelection,
  renderSourceSelection } = require('./source-selection');
const {TEAM_SUMMARY_PROFILE,parseTeamSummarySelection,buildTeamSummaryFallbackSelection,
  assertProtectedTeamSummaryResults,renderTeamSummarySelection}=require('./team-summary-selection');

const RECOVERABLE = new Set(['AI_SPAWN','AI_STDIN','AI_TIMEOUT','AI_QUOTA','AI_MODEL_UNAVAILABLE','AI_BUDGET','AI_EXIT','AI_EMPTY_OUTPUT']);

function assertSourceSelectionConfig(config) {
  if (!config.env.aiSummarize) {
    throw Object.assign(new Error('source_selection requires AI_SUMMARIZE=1'), {code:'AI_SELECTION_REQUIRES_AI'});
  }
  if ((config.env.aiGenerationScope || 'whole') !== 'whole') {
    throw Object.assign(new Error('source_selection requires AI_GENERATION_SCOPE=whole'), {code:'AI_SELECTION_SCOPE'});
  }
  if (config.env.sourceSelectionProfile !== undefined
    && (config.env.sourceSelectionProfile !== TEAM_SUMMARY_PROFILE
      || config.env.reportAudience !== 'team' || Number(config.env.reportDepth) !== 3)) {
    throw Object.assign(new Error('Unsupported source selection profile/audience/depth'),{code:'AI_SELECTION_PROFILE'});
  }
}

async function generateSourceSelection(records, config, meetingDate, options) {
  assertSourceSelectionConfig(config);
  let rawAiOutput = '';
  let content = '';
  let errorCode = null;
  let errorReason = null;
  let providerError = null;
  let usedConfig = config;
  const aiAttempts = [];
  const fallbackAllowed = config.env.sourceSelectionFallback !== false;
  const leaderHighlight = config.reportFilter?.leaderHighlight || {};
  const team=records.profile===TEAM_SUMMARY_PROFILE;
  const renderVersion = team ? records.renderVersion : Number(config.env.reportDepth) === 2 ? 2 : 1;
  try {
    let result;
    try {
      result = await aiSummarize('', config, meetingDate, {prompt:options.prompt,includeRawOutput:true});
    } catch (error) {
      const fallbackProvider=config.env.aiQuotaFallbackProvider;
      if (!PROVIDER_SWITCH_CODES.has(error.code)||!fallbackProvider||fallbackProvider===config.env.aiProvider) throw error;
      const failedOutput=String(error.rawAiOutput||'');
      const retained=options.onFailedAiOutput?.(failedOutput,aiAttempts.length+1)||{};
      aiAttempts.push({provider:config.env.aiProvider,model:config.env.aiModel,
        status:'failed',errorCode:error.code,aiResponseReceived:failedOutput.length>0,...retained});
      usedConfig={...config,env:{...config.env,aiProvider:fallbackProvider,
        aiModel:config.env.aiQuotaFallbackModel}};
      console.warn(`[selection] ${config.env.aiProvider} failed code=${error.code}; retrying provider=${fallbackProvider} model=${usedConfig.env.aiModel}`);
      result = await aiSummarize('', usedConfig, meetingDate, {prompt:options.prompt,includeRawOutput:true});
    }
    rawAiOutput = result.rawAiOutput;
    content = result.content;
    if (aiAttempts.length) aiAttempts.push({provider:result.provider,model:result.model,status:'complete',errorCode:null,
      aiResponseReceived:rawAiOutput.length>0});
  } catch (error) {
    if (aiAttempts.length&&!aiAttempts.some(({provider,model,status}) => provider===usedConfig.env.aiProvider
      && model===usedConfig.env.aiModel&&status==='failed')) {
      aiAttempts.push({provider:usedConfig.env.aiProvider,model:usedConfig.env.aiModel,
        status:'failed',errorCode:error.code||'AI_PROVIDER',aiResponseReceived:Boolean(error.rawAiOutput)});
    }
    if (aiAttempts.length) error.aiAttempts=aiAttempts;
    if (!Object.hasOwn(error,'rawAiOutput')) throw error;
    rawAiOutput = error.rawAiOutput;
    providerError = error;
    errorCode = error.code;
  }
  const parseSelection = text => {
    const parsed = team?parseTeamSummarySelection(text,records,leaderHighlight)
      :parseSourceSelection(text, records, leaderHighlight, config.env.reportDepth);
    if (team) assertProtectedTeamSummaryResults(records,parsed);
    return parsed;
  };
  let selection;
  let selectionError = null;
  if (!providerError) {
    try { selection = parseSelection(content); } catch (error) { selectionError = error; }
  }
  // Ask once more: the depth3 deterministic fallback can omit detail that validation then requires.
  // A failed second request changes nothing, so the first answer's fallback still applies.
  if (!team && fallbackAllowed && selectionError?.code === 'SOURCE_SELECTION_INVALID') {
    const {aiProvider:provider,aiModel:model} = usedConfig.env;
    const recordFailed = (code,output,reason) => {
      const retained = options.onFailedAiOutput?.(output,aiAttempts.length+1)||{};
      aiAttempts.push({provider,model,status:'failed',errorCode:code,...(reason?{errorReason:reason}:{}),
        aiResponseReceived:output.length>0,...retained});
    };
    aiAttempts.pop(); // After a quota fallback this answer was already listed as complete.
    recordFailed(selectionError.code,rawAiOutput,selectionError.message);
    console.warn(`[selection] invalid selection (${selectionError.message}); requesting once more provider=${provider} model=${model}`);
    let second = null;
    let secondError = null;
    try {
      second = await aiSummarize('', usedConfig, meetingDate, {prompt:options.prompt,includeRawOutput:true});
    } catch (error) { secondError = error; }
    if (second) {
      ({rawAiOutput,content} = second);
      aiAttempts.push({provider,model,status:'complete',errorCode:null,aiResponseReceived:rawAiOutput.length>0});
      selectionError = null;
      try { selection = parseSelection(content); } catch (error) { selectionError = error; }
    } else recordFailed(secondError.code||'AI_PROVIDER',String(secondError.rawAiOutput||''));
  }
  // Artifact failures must never be converted into successful fallbacks.
  options.onRawAiOutput(rawAiOutput);
  if (providerError && (!fallbackAllowed || !RECOVERABLE.has(errorCode))) throw providerError;
  if (selectionError) {
    if (!fallbackAllowed || selectionError.code !== (team?'TEAM_SUMMARY_SELECTION_INVALID':'SOURCE_SELECTION_INVALID')) throw selectionError;
    errorCode = selectionError.code;
    errorReason = selectionError.message;
  }
  if (errorCode) {
    selection = team?buildTeamSummaryFallbackSelection(records,leaderHighlight,{protectResults:true})
      :buildFallbackSelection(records, config.env.reportDepth, { renderVersion });
    if (team) assertProtectedTeamSummaryResults(records,selection);
    console.warn(`[selection] deterministic fallback reason=${errorCode}${errorReason ? ` (${errorReason})` : ''}; no additional AI call`);
  }
  if (!team) {
    const selectionOptions = { fallback: Boolean(errorCode) };
    const replacements = postprocessSourceSelection(selection, records, config.env.reportDepth, selectionOptions);
    if (replacements.length) {
      console.warn(`[selection] undated status replacements: ${replacements.map(({ from, to }) => `${from} -> ${to || '(removed)'}`).join(', ')}`);
    }
  }
  const evidence = {
    schemaVersion:1, origin:errorCode ? 'deterministic_fallback' : 'ai',
    errorCode, ...(errorReason ? {errorReason} : {}),
    aiResponseReceived:rawAiOutput.length > 0,
    aiProvider:usedConfig.env.aiProvider,aiModel:usedConfig.env.aiModel,aiAttempts,selection,
    ...(team ? {profile:TEAM_SUMMARY_PROFILE,renderVersion} : renderVersion === 2 ? {renderVersion} : {}),
  };
  return {
    content:(team?renderTeamSummarySelection:renderSourceSelection)(records, selection, {
      fallback:Boolean(errorCode),leaderHighlight,reportDepth:config.env.reportDepth,renderVersion,
    }),
    rawAiOutput, evidence,
  };
}

module.exports = {generateSourceSelection, assertSourceSelectionConfig};
