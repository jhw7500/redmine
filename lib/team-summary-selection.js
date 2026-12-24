const { hashObject } = require('./report-artifact');
const { normalizeFactSource } = require('./text-normalization');
const { summarySourceLines } = require('./summary-provenance');
const { buildTeamEvidenceFacts, releaseStageClaims } = require('./team-evidence');
const { findOpenStatusOccurrences, splitOpenStatusClauseSpans } = require('./open-status-clauses');
const { evaluateSummaryQuality } = require('./summary-quality-gate');
const { extractSchemaV2FactOccurrences, extractVerdictOccurrences } = require('./fact-occurrences');
const { projectBalancedMarkdownDestinations } = require('./collector');
const { TYPE_HEADINGS, isChangelogQueueChange, cpuComparisonKind } = require('./source-selection');

const TEAM_SUMMARY_PROFILE = 'team_summary_v1';
const TEAM_SUMMARY_RENDER_VERSION = 7;
const THEMES = Object.freeze({
  stability: '안정성',
  implementation: '구현·연동',
  verification: '검증·분석',
  delivery: '빌드·배포',
});
const TECHNICAL = /`|…|\.\.\.|#[0-9]+|\b(?:sha(?:256)?|hash|srcversion)\b|\/(?:home|usr|opt|var|srv|workspace|work|build|tmp|mnt)\/[\w./-]+|\b(?:src|lib|dist|test|scripts)\/[\w./-]+|(?<![\p{L}\p{N}_])[\p{L}\p{N}]+_[\p{L}\p{N}_]+(?![\p{L}\p{N}_])|\b[A-Za-z_]\w*\s*\(\s*\)|\b[\w.-]+\.(?:c|h|cpp|hpp|js|py|sh|ko|json|ya?ml|toml|md)\b|\b(?:git|node|python3?|bash|bitbake|pytest|curl|systemctl|jq)\s+[A-Za-z_-][\w/-]*/iu;
// The v1/v2 compiler excluded titles based on failure wording. A clause about the
// code before the change ("수정 전 소스에서 3개 실패") is the required revert check, and a
// zero count next to the word ("실패 0개", "0 실패", "실패·취소·skip 모두 0개") reports none.
const FAILURE_WORD = /미통과|불합격|NO-GO|실패|\bfail(?:ed|s|ure)?\b(?!-)/gi;
const PRE_CHANGE = /수정\s*전|변경\s*전|이전|되돌리|\b(?:before|revert(?:ed)?|baseline)\b|merge-base/i;

function statesFailure(text) {
  for (const clause of String(text).split(/[;\n]|[.!?](?=\s|$)/)) {
    if (PRE_CHANGE.test(clause)) continue;
    for (const match of clause.matchAll(FAILURE_WORD)) {
      const before = clause.slice(0, match.index);
      const after = clause.slice(match.index + match[0].length);
      if (/(?:^|[^\d.,])0\s*(?:개|건|회)?\s*$/.test(before)) continue;
      if (/^(?:\s*[·,/]\s*[^\s,;.·/]+)*\s*(?:모두\s*)?[:=]?\s*0(?!\d|[.,]\d)/.test(after)) continue;
      return true;
    }
  }
  return false;
}
const VERIFICATION_COMMAND = /^(`?)(?:node --test(?:\s+(?:--test-concurrency=[1-9]\d*\s+)?(?!-)[\w./*-]+)?|node --check\s+(?!-)[\w./-]+|shellcheck(?:\s+tests?)?)\1(?:\s*:\s*|\s+(?=\d))/;
const VERIFICATION_LABEL = /^(?:(?:(?:전체|새|단위|회귀|통합|보드|실기기)\s+)?(?:테스트|시험|검증)|실기(?:기)?|실타깃)(?:\s*:\s*|\s+)/;
const POSITIVE_COUNT = '(?:[1-9]\\d*|[1-9]\\d{0,2}(?:,\\d{3})+)';
const PASS_RESULT = new RegExp(
  '^(?:(?:' + POSITIVE_COUNT + '\\s*(?:개|건|회)?\\s+)?(?:통과(?:함|했다|했습니다)?|pass(?:ed)?)'
  + '|전체\\s+' + POSITIVE_COUNT + '\\s*개\\s+실행\\s*·\\s*통과)$', 'i',
);
const RESULT_COUNTER = '(?:실패|취소|건너뜀|스킵|fail(?:ed|s|ures?)?|cancel(?:led|ed)?|skip(?:ped)?)';
const ZERO_RESULT_COUNT = new RegExp(
  '^(?:' + RESULT_COUNTER + '(?:\\s*[·/]\\s*' + RESULT_COUNTER + ')*\\s*(?:모두\\s*)?[:=]?\\s*0\\s*[개건회]?'
  + '|0\\s*[개건회]?\\s*' + RESULT_COUNTER + ')$', 'i',
);
const BASELINE_FAILURE = new RegExp(
  '^(?:수정|변경)\\s*전(?:\\s+(?:소스|코드)(?:에서|에\\s+새\\s+시험만\\s+적용하면)?)?\\s+'
  + '(?:' + POSITIVE_COUNT + '\\s*[개건회]?\\s+)?(?:실패(?:함|했다)?|fail(?:ed)?)$', 'i',
);

function hasPassingTestCounts(result) {
  if (!result.includes('/')) return false;
  // Use the same count semantics as the source fact catalog. The result must
  // own the entire clause once the command or test label has been removed.
  const [fact] = extractSchemaV2FactOccurrences(result);
  if (fact?.kind !== 'test_result' || fact.start !== 0 || fact.end !== result.length) return false;
  const { pass, total, fail, unsafeCount } = fact.semantic;
  return !unsafeCount && pass > 0 && pass === total && fail === 0;
}

function hasCurrentVerificationPass(verificationLines) {
  let passed = false;
  for (const verification of verificationLines) {
    if (/[?…]|\.(?:[ \t]*\.){2}/.test(verification)) return false;
    // A slash between test counts is part of the result, even with spaces.
    const line = verification.replace(/(\d)[ \t]+\/[ \t]+(?=\d)/g, '$1/');
    const clauses = splitOpenStatusClauseSpans(line);
    if (!clauses.length) return false;
    for (const { text, end } of clauses) {
      // The collector can join sentence-ending bullets with a semicolon.
      const clause = line[end] === ';' ? text.replace(/\.$/, '') : text;
      const result = clause.replace(VERIFICATION_COMMAND, '').replace(VERIFICATION_LABEL, '');
      if (PASS_RESULT.test(result) || hasPassingTestCounts(result)) passed = true;
      else if (!ZERO_RESULT_COUNT.test(result) && !BASELINE_FAILURE.test(result)) return false;
    }
  }
  return passed;
}

const DISALLOWED_ENDING =/(?:습니다|입니다|했다|하였다|되었다|한다|된다|이다|있다|없다)[.!?]?\s*$/;
const NOT_READY = /내부\s*검토용|(?:경로|언어)[^.\n]{0,20}미정|발송\s*전[^.\n]*(?:제거|정리)|남은\s*일|팀\s*공유\s*필요|(?:Claude|claude\.ai)\s*문서\s*\(\s*비공개|초안[\s\S]{0,80}(?:검토|작성)\s*중|(?:검토|작성)\s*중(?![^.\n]{0,40}(?:완료|마쳤|끝냈|종료|해결))/i;

function fail(message, code = 'TEAM_SUMMARY_RECORDS_INVALID') {
  throw Object.assign(new Error(message), { code });
}

function isTeamSummaryRenderVersion(version) {
  return Number.isInteger(version) && version >= 1 && version <= TEAM_SUMMARY_RENDER_VERSION;
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}

function samePath(left, right) {
  return Array.isArray(left) && Array.isArray(right)
    && left.length === right.length && left.every((part, index) => part === right[index]);
}

function sourceLines(source) {
  const lines = [];
  let start = 0;
  String(source).split('\n').forEach((text, index) => {
    lines.push({ index, line: index + 1, start, end: start + text.length, text });
    start += text.length + 1;
  });
  return lines;
}

function semanticSpan(line, prefix) {
  let start = line.start + prefix;
  let end = line.end;
  while (start < end && /\s/.test(line.text[start - line.start])) start += 1;
  while (end > start && /\s/.test(line.text[end - line.start - 1])) end -= 1;
  return { start, end };
}

function sentenceSpans(source, span, facts = []) {
  const spans = [];
  let start = span.start;
  let delimiters = 0;
  let code = false;
  for (let cursor = span.start; cursor < span.end; cursor += 1) {
    const char = source[cursor];
    if (char === '`') code = !code;
    if (code) continue;
    if ('([{'.includes(char)) delimiters += 1;
    if (')]}'.includes(char) && delimiters > 0) delimiters -= 1;
    if (!delimiters && '.!?'.includes(char) && /\s/.test(source[cursor + 1] || '')) {
      if (char === '.' && /\d/.test(source[cursor - 1] || '') && /\d/.test(source[cursor + 1] || '')) continue;
      let end = cursor + 1;
      while (start < end && /\s/.test(source[start])) start += 1;
      if (end > start) spans.push({ start, end });
      start = cursor + 1;
    }
  }
  while (start < span.end && /\s/.test(source[start])) start += 1;
  if (span.end > start) spans.push({ start, end: span.end });
  for (const fact of facts.filter(item => item.sourceLocation
    && item.sourceLocation.start < span.end && span.start < item.sourceLocation.end)) {
    if (fact.sourceLocation.start < span.start || fact.sourceLocation.end > span.end) return null;
    const first = spans.findIndex(part => part.start < fact.sourceLocation.end
      && fact.sourceLocation.start < part.end);
    const last = spans.findLastIndex(part => part.start < fact.sourceLocation.end
      && fact.sourceLocation.start < part.end);
    if (first === -1 || last === -1) return null;
    if (first !== last) spans.splice(first, last - first + 1, {
      start: spans[first].start,
      end: spans[last].end,
    });
  }
  return spans;
}

function transformEnding(text, renderVersion = 1) {
  const match = String(text).match(/([.!?]?)$/);
  const punctuation = match[1];
  const body = text.slice(0, text.length - punctuation.length);
  if (renderVersion >= 2 && body.endsWith('부터 확인한다')) {
    return `${body.slice(0, -'부터 확인한다'.length)}부터 확인하는 순서${punctuation}`;
  }
  const replacements = [
    ['했습니다', '했음'], ['하였다', '했음'], ['되었다', '되었음'],
    ['합니다', '함'], ['했다', '했음'], ['한다', '함'], ['된다', '됨'],
    ['있다', '있음'], ['없다', '없음'], ['이다', '임'],
  ];
  for (const [from, to] of replacements) {
    if (body.endsWith(from)) return `${body.slice(0, -from.length)}${to}${punctuation}`;
  }
  return text;
}

function factsInside(facts, spans) {
  return facts.filter(fact => fact.sourceLocation && spans.some(span =>
    fact.sourceLocation.start >= span.start && fact.sourceLocation.end <= span.end));
}

function annotateSpan(source, span, facts, renderVersion = 1) {
  let text = source.slice(span.start, span.end);
  const inside = facts.filter(fact => fact.sourceLocation
    && fact.sourceLocation.start >= span.start && fact.sourceLocation.end <= span.end)
    .sort((left, right) => right.sourceLocation.start - left.sourceLocation.start);
  for (const fact of inside) {
    const start = fact.sourceLocation.start - span.start;
    const end = fact.sourceLocation.end - span.start;
    if (text.slice(start, end) !== fact.raw) fail(`Fact ${fact.id} changed inside a summary claim`);
    text = `${text.slice(0, start)}[[fact:${fact.id}]]${text.slice(end)}`;
  }
  return transformEnding(text, renderVersion);
}

function hasOpenStatus(text, renderVersion) {
  // Rebuilding sealed v1-v3 records must preserve their original candidate set,
  // so those versions keep the classifier call they were sealed with.
  const occurrences = renderVersion >= 4
    ? findOpenStatusOccurrences(text, { ignoreReportValidationDescriptions: true })
    : findOpenStatusOccurrences(text);
  return occurrences.length > 0;
}

function displayQueueSettings(text) {
  return text.replace(/`((?:optimize\.enabled|engine)=[\w.-]+)`/g, '$1');
}

function candidateIsReadable(candidate, source, config, section, facts, renderVersion) {
  const raw = candidate.spans.map(span => source.slice(span.start, span.end)).join('\n');
  const visible = candidate.queueChange ? displayQueueSettings(raw) : raw;
  if (hasOpenStatus(raw, renderVersion) || TECHNICAL.test(visible) || NOT_READY.test(raw)) return false;
  const byId = new Map(facts.map(fact => [fact.id, fact.raw]));
  const bodies = candidate.projection.map(item => item.text
    .replace(/\[\[fact:([TQVS]\d{4})\]\]/g, (_reference, id) => byId.get(id) || '')
    .replace(/\s*\[\[source:[CN]\d{4}\]\]/g, ''));
  if (bodies.some(text => DISALLOWED_ENDING.test(text))) return false;
  const heading = config.env?.sectionHeader || '#### 조현우';
  const rendered = [heading, `- ${section.path[0]}`, '  - 검증·분석',
    ...candidate.projection.map((item, index) => `${'  '.repeat(2 + item.depth)}- ${bodies[index]}`)].join('\n');
  const quality = evaluateSummaryQuality(rendered, {
    ...config,
    env: { ...(config.env || {}), reportAudience: 'team', sectionHeader: heading },
  });
  return quality.blocking.length === 0;
}

function catalogHashesAreOwned(factCatalog, coverageCatalog) {
  const catalogHash = hashObject({ schemaVersion: factCatalog.schemaVersion, facts: factCatalog.facts });
  const coverageCatalogHash = hashObject({
    schemaVersion: coverageCatalog.schemaVersion,
    sections: coverageCatalog.sections,
    items: coverageCatalog.items,
    knownPaths: coverageCatalog.knownPaths,
  });
  if (catalogHash !== factCatalog.catalogHash || coverageCatalogHash !== coverageCatalog.coverageCatalogHash) {
    fail('Fact or coverage catalog ownership changed');
  }
}

function sectionForPath(sections, path) {
  return sections.find(section => samePath(section.path, path));
}

function sectionBodyLines(lines, section, config) {
  const sectionRoot = section.path[0];
  const roots = new Set(Object.values(config.categories || {}).map(category => category.parent));
  roots.add(sectionRoot);
  const headings = lines.flatMap(line => {
    const name = line.text.match(/^[-*+]\s+(.+?)\s*$/)?.[1];
    return name && roots.has(name) ? [{ name, line: line.line }] : [];
  });
  const ownHeadings = headings.filter(heading => heading.name === sectionRoot);
  // A later occurrence can contain additional work even when the first block is session-only.
  if (ownHeadings.length !== 1 || ownHeadings[0].line !== section.sourceLine) return null;
  const next = headings.find(heading => heading.line > section.sourceLine);
  const end = next ? next.line - 1 : lines.length;
  const body = lines.slice(section.sourceLine, end);
  if (end === lines.length) {
    while (body.length && !body.at(-1).text.trim()) body.pop();
    if (body.at(-1)?.text.trim() === '---'
      && /^\*작성:[^\r\n]*\*$/.test(body.at(-2)?.text.trim() || '')) body.splice(-2);
  }
  return body.filter(line => line.text.trim());
}

function hasProvablyNoSupportedSources(lines, section, config) {
  const body = sectionBodyLines(lines, section, config);
  if (body === null) return false;
  if (!body.length) return true;
  if (body.every(line => /^  [-*+] \[CC\] \S/.test(line.text))) return true;

  const metadata = structuralMetadata(config, section);
  let explicitEmpty = false;
  const bullets = [];
  for (const line of body) {
    const bullet = line.text.match(/^(\s*)[-*+]\s+(.+)$/);
    if (!bullet || bullet[1].replace(/\t/g, '    ').length < 2) return false;
    bullets.push({ indent: bullet[1].replace(/\t/g, '    ').length, text: bullet[2] });
  }
  for (let index = 0; index < bullets.length; index += 1) {
    const bullet = bullets[index];
    if (bullet.text === '(변경 없음)') {
      explicitEmpty = true;
      if (bullets[index + 1]?.indent > bullet.indent) return false;
      continue;
    }
    if (!metadata.has(bullet.text) || !bullets[index + 1]
      || bullets[index + 1].indent <= bullet.indent) return false;
  }
  return explicitEmpty;
}

function rawOwnedChildren(lines, lineNumber, ownerIndent) {
  const children = [];
  for (let index = lineNumber; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.text.trim()) continue;
    const bullet = line.text.match(/^(\s*)[-*+]\s+(.+)$/);
    const indent = (bullet?.[1] || line.text.match(/^\s*/)[0]).replace(/\t/g, '    ').length;
    if (bullet && indent <= ownerIndent) break;
    if (!bullet && indent <= ownerIndent) return null;
    children.push({ line, bullet });
  }
  return children;
}

function bulletAncestorsAt(lines, targetIndex) {
  const stack = [];
  for (let index = 0; index <= targetIndex; index += 1) {
    const match = lines[index].text.match(/^(\s*)[-*+]\s+(.+)$/);
    if (!match) continue;
    const indent = match[1].replace(/\t/g, '    ').length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    if (index === targetIndex) return [...stack];
    stack.push({ indent, text: match[2], index });
  }
  return [...stack];
}

function structuralMetadata(config, section) {
  const names = new Set(section.path);
  for (const category of Object.values(config.categories || {})) {
    if (category.parent === section.path[0] && typeof category.label === 'string' && category.label.trim()) {
      names.add(category.label.trim());
    }
  }
  // The collector groups Git work under change-type headings and, in ETC, under
  // each repository's display name. Both are structure, not conditions.
  for (const heading of TYPE_HEADINGS) names.add(heading);
  for (const [name, repo] of Object.entries(config.repos || {})) {
    names.add(name);
    if (typeof repo?.displayName === 'string' && repo.displayName.trim()) names.add(repo.displayName.trim());
  }
  return names;
}

function unsafeAncestor(lines, lineNumber, section, config) {
  const metadata = structuralMetadata(config, section);
  return bulletAncestorsAt(lines, lineNumber - 1)
    .some(ancestor => !metadata.has(ancestor.text));
}

function childSemanticSpan(line, bullet) {
  if (bullet) return semanticSpan(line, line.text.indexOf(bullet[2]));
  const known = line.text.match(/^\s*↳\s*(?:출처 요약|목적|변경|검증|원인|수정)\s*:\s*/);
  if (known) return semanticSpan(line, known[0].length);
  return semanticSpan(line, line.text.match(/^\s*/)[0].length);
}

function notionCandidates(source, lines, facts, { entriesByLine, provenance }, sections, config, renderVersion) {
  const result = [];
  for (const [lineNumber, entry] of entriesByLine) {
    const line = lines[lineNumber - 1];
    const match = line?.text.match(/^(\s*)[-*+]\s+\[Notion\]\s+(.+)$/);
    const section = sectionForPath(sections, entry.requiredPath);
    if (!match || !section || unsafeAncestor(lines, lineNumber, section, config)) continue;
    const titleOffset = line.text.indexOf(match[2]);
    const spans = [semanticSpan(line, titleOffset)];
    const children = rawOwnedChildren(lines, lineNumber, match[1].replace(/\t/g, '    ').length);
    if (children === null) continue;
    let ambiguous = false;
    const referenceSpans = [];
    const referenceBodies = [];
    for (const child of children) {
      if (provenance) {
        const binding = provenance.get(child.line.line);
        if (!binding || binding.parentLine !== lineNumber) { ambiguous = true; break; }
        if (binding.kind === 'report_reference') {
          const prefix = child.line.text.match(/^\s*↳\s*자료\s*:\s*/)?.[0];
          if (!prefix) { ambiguous = true; break; }
          const referenceSpan = semanticSpan(child.line, prefix.length);
          referenceSpans.push({ ...referenceSpan, kind: 'report_reference' });
          referenceBodies.push(source.slice(referenceSpan.start, referenceSpan.end));
          continue;
        }
        if (binding.kind !== 'notion_summary') { ambiguous = true; break; }
      }
      const semantic = childSemanticSpan(child.line, child.bullet);
      const parts = sentenceSpans(source, semantic, facts);
      if (!parts) { ambiguous = true; break; }
      spans.push(...parts);
    }
    if (ambiguous) continue;
    const ownedFacts = factsInside(facts, spans);
    const projection = spans.map((span, index) => ({
      depth: index === 0 ? 0 : 1,
      text: `${annotateSpan(source, span, ownedFacts, renderVersion)}${index === 0 ? ` [[source:${entry.id}]]` : ''}`,
    }));
    if (referenceBodies.length) projection[0].text += ` · 자료: ${referenceBodies.join(' · ')}`;
    const cpuComparison = renderVersion >= 6
      ? spans.map(span => cpuComparisonKind(source.slice(span.start, span.end))).find(Boolean) : undefined;
    result.push({ sectionId: section.id, spans, projection, sourceIds: [entry.id], referenceSpans,
      ...(cpuComparison ? { cpuComparison } : {}) });
  }
  return result;
}

function changelogCandidate(source, bullet, sectionId, facts, renderVersion) {
  const entry = /^CHANGELOG (v?\d+(?:\.\d+){1,3}) · (.+?) — (.+)$/d.exec(bullet.body);
  if (!entry || /…|\.{3}/.test(entry[3])) return null;
  const offset = bullet.line.start + bullet.bodyOffset;
  const [version, heading, change] = entry.indices.slice(1).map(([start, end]) =>
    ({ start: offset + start, end: offset + end }));
  // The collector retains trailing issue citations for detailed reports.
  const body = entry[3].replace(/\s*\(#\d+(?:\s*[,·]\s*#\d+)*\)[.!?]?$/, '');
  if (releaseStageClaims(body).some(claim => claim.state !== 'complete')) return null;
  const parts = sentenceSpans(source, { ...change, end: change.start + body.length }, facts);
  if (!parts?.length) return null;
  const queueChange = renderVersion >= 5 && isChangelogQueueChange(bullet.body);
  const last = parts.at(-1);
  // Keep the behavior and its conditions. A separate rollback command is
  // operational detail; the detailed report carries the complete note.
  if (queueChange && parts.length > 1
    && /^종전 값은\s+`[^`\n]+`\s*(?:으)?로\s+되돌린다[.!]?$/.test(source.slice(last.start, last.end))) {
    parts.pop();
  }
  const spans = [version, heading, ...parts];
  const annotate = span => {
    const text = annotateSpan(source, span, facts, renderVersion);
    return queueChange ? displayQueueSettings(text) : text;
  };
  return {
    sectionId,
    spans,
    sourceIds: [],
    releaseNote: true,
    ...(queueChange ? { queueChange: true } : {}),
    projection: [
      { depth: 0, text: `릴리즈 버전 ${annotate(version)} · ${annotate(heading)}` },
      ...parts.map(span => ({ depth: 1, text: annotate(span) })),
    ],
  };
}

function gitCandidates(source, lines, facts, sections, config, renderVersion) {
  const bullets = lines.flatMap(line => {
    const match = line.text.match(/^(\s*)[-*+]\s+(.+)$/);
    return match ? [{ line, indent: match[1].replace(/\t/g, '    ').length, body: match[2], bodyOffset: line.text.indexOf(match[2]) }] : [];
  });
  const result = [];
  for (const bullet of bullets) {
    if (/^(?:\[Notion\]|\(변경 없음\)$)/.test(bullet.body)) continue;
    const section = sections.find(entry => {
      const startLine = entry.sourceLine;
      const next = sections.find(other => other.sourceLine > startLine)?.sourceLine || lines.length + 1;
      return bullet.line.line > startLine && bullet.line.line < next;
    });
    if (!section || bullet.indent < 2 || unsafeAncestor(lines, bullet.line.line, section, config)) continue;
    const releaseNote = renderVersion >= 4
      ? changelogCandidate(source, bullet, section.id, facts, renderVersion) : null;
    if (releaseNote) {
      result.push(releaseNote);
      continue;
    }
    const continuations = [];
    let ambiguous = false;
    for (let index = bullet.line.index + 1; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line.text.trim()) continue;
      const child = line.text.match(/^(\s*)[-*+]\s+/);
      if (child) {
        if (child[1].replace(/\t/g, '    ').length > bullet.indent) ambiguous = true;
        break;
      }
      const label = line.text.match(/^\s*↳\s*(?:목적|변경|검증|원인|수정)\s*:\s*/)?.[0];
      if (!label) { ambiguous = true; break; }
      continuations.push({ line, label, kind: label.match(/(?:목적|변경|검증|원인|수정)/)?.[0] });
    }
    if (ambiguous || !continuations.some(item => item.kind === '목적')
      || !continuations.some(item => item.kind === '변경')) continue;
    const spans = [semanticSpan(bullet.line, bullet.bodyOffset)];
    for (const continuation of continuations) {
      const parts = sentenceSpans(source,
        semanticSpan(continuation.line, continuation.label.length), facts);
      if (!parts) { ambiguous = true; break; }
      spans.push(...parts);
    }
    if (ambiguous) continue;
    const ownedFacts = factsInside(facts, spans);
    const bundle = {
      sectionId: section.id,
      spans,
      projection: spans.map((span, index) => ({
        depth: index === 0 ? 0 : 1,
        text: annotateSpan(source, span, ownedFacts, renderVersion),
      })),
      sourceIds: [],
    };
    result.push(bundle);
    // A title stated as a result needs current verification before its details
    // can be dropped. Replay older summaries with the rule they were built with.
    const title = spans[0];
    const titleText = source.slice(title.start, title.end);
    const bundleText = spans.map(span => source.slice(span.start, span.end)).join('\n');
    const verification = continuations.filter(item => item.kind === '검증');
    const verified = renderVersion >= 3
      ? hasCurrentVerificationPass(verification.map(({ line, label }) => line.text.slice(label.length)))
      : !statesFailure(verification.map(({ line }) => line.text).join('\n'));
    if (!factsInside(facts, [title]).length && !extractVerdictOccurrences(titleText).length
      && !hasOpenStatus(bundleText, renderVersion) && !NOT_READY.test(bundleText)
      && verified) {
      result.push({
        sectionId: section.id,
        spans: [title],
        projection: [{ depth: 0, text: annotateSpan(source, title, [], renderVersion) }],
        sourceIds: [],
        titleOnlyFor: bundle,
      });
    }
  }
  return result;
}

function measurementContextIsIndependent(lines, item, section, config, renderVersion) {
  const targetIndex = item.sourceLocation.line - 1;
  const row = lines[targetIndex];
  const bullet = row.text.match(/^(\s*)[-*+]\s+(.+)$/);
  // A fragment inside another item's notes has no independent ownership proof.
  // Keep its entire Git/Notion bundle, rather than guessing which sibling text qualifies it.
  if (!bullet || unsafeAncestor(lines, row.line, section, config)) return false;
  const body = semanticSpan(row, row.text.indexOf(bullet[2]));
  if (body.start !== item.sourceLocation.start || body.end !== item.sourceLocation.end) return false;
  const indent = bullet[1].replace(/\t/g, '    ').length;
  for (let index = targetIndex + 1; index < lines.length; index += 1) {
    const next = lines[index];
    if (!next.text.trim()) continue;
    const boundary = next.text.match(/^(\s*)[-*+]\s+/);
    if (boundary && boundary[1].replace(/\t/g, '    ').length <= indent) break;
    return false;
  }
  if (extractVerdictOccurrences(row.text).length || hasOpenStatus(row.text, renderVersion)) return false;
  return true;
}

function releaseComponentContext(source, lines, item, scalarFacts, section, renderVersion) {
  const targetIndex = item.sourceLocation.line - 1;
  const stack = [];
  for (let index = 0; index <= targetIndex; index += 1) {
    const line = lines[index];
    const match = line.text.match(/^(\s*)[-*+]\s+(.+)$/);
    if (!match) continue;
    const indent = match[1].replace(/\t/g, '    ').length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const bodyOffset = line.text.indexOf(match[2]);
    stack.push({
      indent,
      text: match[2],
      span: semanticSpan(line, bodyOffset),
    });
  }
  for (const candidate of [...stack].reverse()) {
    if (section.path.includes(candidate.text)
      || /(?:릴리즈|release|버전|설치|배포|전달|납품|예정|계획|실패|완료|성공|적용)/i.test(candidate.text)
      || TECHNICAL.test(candidate.text)
      || hasOpenStatus(candidate.text, renderVersion)
      || extractVerdictOccurrences(candidate.text).length
      || scalarFacts.some(fact => fact.sourceLocation
        && fact.sourceLocation.start < candidate.span.end
        && candidate.span.start < fact.sourceLocation.end)) continue;
    return candidate;
  }
  return null;
}

function hasReleaseIntent(text, renderVersion = 1) {
  // Sealed v1-v3 records were compiled with this exact verb set.
  if (renderVersion < 4) {
    return /(?:로|으로)\s*(?:맞(?:추|춘|췄)|갱신|업데이트|올리|올렸|전환)|(?:워크플로|자동화)[^\n]*(?:맞(?:추|춘|췄)|갱신|업데이트)|canary로\s*전환/.test(text);
  }
  const action = '(?:맞(?:추|춘|췄)|갱신|업데이트|올(?:리|린|림|려|렸)|전환)';
  return new RegExp(`(?:로|으로)\\s*${action}|(?:워크플로|자동화)[^\\n]*${action}|canary로\\s*전환`).test(text);
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The name written before the version, and where the line that states the version says that this package
// moves to it ("pkg 를 2.0.2 로").
function releaseName(lines, item, descriptor, scalarFacts) {
  const key = descriptor.key?.split('|package:').at(-1);
  if (!key) return null;
  const line = lines[item.sourceLocation.line - 1];
  const found = line.text.match(new RegExp(`${escapeRegExp(key)}(?=\\s*(?:를|을)\\s*${escapeRegExp(item.raw)}\\s*(?:으로|로)(?![가-힣]))`, 'i'));
  if (!found) return { key };
  // The key starts at a Latin letter and has a length limit. What is shown is the whole word around it.
  const word = line.text.slice(0, found.index).match(/[\p{L}\p{N}_.+-]*$/u)[0] + key;
  const end = line.start + found.index + key.length;
  const start = end - word.length;
  // A model number that ends the word ("W9098") is marked like any other. Any other number in it ("24V-board",
  // "1.2.3-webpart") would be checked as a value of this release, and a word after a sign is not a name.
  const isName = !/^[.+-]|\d\.\d/.test(word) && scalarFacts.every(({ id, sourceLocation: at }) =>
    !at || at.end <= start || end <= at.start || (id.startsWith('V') && start <= at.start && at.end === end));
  return isName ? { key: word, span: { start, end } } : { key };
}

// The title of the release: the evidence line itself when it is a bullet, or else the nearest bullet
// above it that states the same version of the same package.
function releaseTitle(lines, item, name) {
  const titleOf = line => ({ line,
    span: semanticSpan(line, line.text.match(/^\s*[-*+]\s+(?:\[Notion\]\s+)?/)[0].length) });
  const own = lines[item.sourceLocation.line - 1];
  if (/^\s*[-*+]\s+/.test(own.text)) return titleOf(own);
  const number = item.raw.replace(/^v/i, '');
  // "2.4" may be a measured value; only "v2.4" is a version there.
  const version = `${/\..*\./.test(number) ? 'v?' : 'v'}${escapeRegExp(number)}(?![.+-]?\\w|~[A-Za-z])`;
  const states = [new RegExp(`(?<![\\d.])${version}`, 'i')];
  if (name) states.push(new RegExp(`(?<![\\w.-])${escapeRegExp(name.key)}(?!\\w|[._-](?!${version})\\w)`, 'i'));
  for (const ancestor of bulletAncestorsAt(lines, own.index).reverse()) {
    if (states.every(pattern => pattern.test(ancestor.text))) return titleOf(lines[ancestor.index]);
  }
  return null;
}

// Issue numbers are left out only where the words around them keep their meaning: parentheses that
// hold nothing else and end the title or a quoted title, or the parts of a bundle ("묶음"). In
// "(#61 취소)" and "(#61) 되돌림" the word is about the number.
const ISSUE_LIST = String.raw`(?:PR\s*)?#\d+(?!\w)(?:\s*[·,~]\s*(?:PR\s*)?#\d+(?!\w))*`;
const ISSUE_NUMBERS = new RegExp([
  String.raw`(?:(?<=[\p{L}\p{N})])\s*|(?<=["'])\s+)\(${ISSUE_LIST}\)(?=$|["'])`,
  String.raw`(?<=\([^()]*묶음)\s*${ISSUE_LIST}(?=\))`,
  String.raw`(?<=\()${ISSUE_LIST}\s*(?=묶음\))`,
].join('|'), 'gu');

// Whether a heading above the title, or anything below it, may qualify what the title states.
// Only a purpose or a cause may mention a failure: it says what was wrong before the change. Counts
// are not read, so "실패 0건" leaves the title out as well.
function titleIsQualified(lines, { line }, metadata, renderVersion) {
  if (bulletAncestorsAt(lines, line.index).some(ancestor => !metadata.has(ancestor.text))) return true;
  const indentOf = text => text.match(/^\s*/)[0].replace(/\t/g, '    ').length;
  for (const { text } of lines.slice(line.index + 1)) {
    if (/^\s*[-*+]\s+/.test(text) && indentOf(text) <= indentOf(line.text)) return false;
    if (hasOpenStatus(text, renderVersion) || NOT_READY.test(text)
      || (!/^\s*↳\s*(?:목적|원인)\s*:/.test(text) && /실패|미통과|불합격|NO-GO|fail/i.test(text))) return true;
  }
  return false;
}

// What a release shows when its context is a change type such as "기타". That heading does not say what
// was released, so the item's own title takes its place. A version that only a note states is shown
// with the name in that note, and a title that cannot be shown as a sentence leaves only the version.
function releaseDisplay(source, lines, item, descriptor, candidate, { scalarFacts, section, config, renderVersion, notion }) {
  const [context, version] = candidate.spans;
  if (!TYPE_HEADINGS.has(source.slice(context.start, context.end))) return undefined;
  const name = releaseName(lines, item, descriptor, scalarFacts);
  const title = releaseTitle(lines, item, name);
  const readable = display => candidateIsReadable(display, source, config, section, scalarFacts, renderVersion);
  const versionOnly = { spans: [version], projection: [{ ...candidate.projection[1], depth: 0 }], sourceIds: [] };
  if (!title && name?.span) {
    const text = [name.span, version]
      .map(span => annotateSpan(source, span, factsInside(scalarFacts, [span]), renderVersion)).join(' 버전 ');
    const named = { spans: [name.span, version], projection: [{ depth: 0, text }], sourceIds: [] };
    if (readable(named)) return { short: named };
  }
  if (!title || titleIsQualified(lines, title, structuralMetadata(config, section), renderVersion)) return { short: versionOnly };
  const raw = source.slice(title.span.start, title.span.end);
  if (/[[\]]/.test(raw)) return { short: versionOnly };
  const spans = [];
  const removed = [];
  let { start } = title.span;
  for (const match of raw.matchAll(ISSUE_NUMBERS)) {
    const end = title.span.start + match.index;
    spans.push({ start, end });
    start = end + match[0].length;
    removed.push({ id: '', raw: match[0], sourceLocation: { start: end, end: start } });
  }
  if (start < title.span.end) spans.push({ start, end: title.span.end });
  // The numbers are found once, in the source: in the annotated text a marker may stand before them.
  const text = transformEnding(annotateSpan(source, title.span, [...factsInside(scalarFacts, spans), ...removed], renderVersion)
    .replaceAll('[[fact:]]', ''), renderVersion);
  const owner = notion.entriesByLine.get(title.line.line);
  const sourceIds = owner && samePath(owner.requiredPath, section.path) ? [owner.id] : [];
  const sentence = { spans, projection: [{ depth: 0, text: [text, ...sourceIds.map(id => `[[source:${id}]]`)].join(' ') }], sourceIds };
  return readable(sentence) ? { short: versionOnly, sentence, title: title.span } : { short: versionOnly };
}

function releaseAncestorClause(source, lines, item, scalarFacts, section, renderVersion) {
  for (const ancestor of bulletAncestorsAt(lines, item.sourceLocation.line - 1).reverse()) {
    if (section.path.includes(ancestor.text)) continue;
    const line = lines[ancestor.index];
    const match = line.text.match(/^(\s*)[-*+]\s+(.+)$/);
    const span = semanticSpan(line, line.text.indexOf(match[2]));
    const raw = source.slice(span.start, span.end);
    if (!hasReleaseIntent(raw, renderVersion) || TECHNICAL.test(raw) || NOT_READY.test(raw)
      || hasOpenStatus(raw, renderVersion) || extractVerdictOccurrences(raw).length
      || /(?:설치|배포|전달|납품|예정|계획)/.test(raw)
      || !scalarFacts.some(fact => /^v?\d+(?:\.\d+){1,3}/i.test(fact.raw)
        && fact.sourceLocation && span.start <= fact.sourceLocation.start
        && fact.sourceLocation.end <= span.end)) continue;
    return { span, text: annotateSpan(source, span, factsInside(scalarFacts, [span]), renderVersion) };
  }
  return null;
}

function releaseDescriptor(item, line, lines, section, renderVersion) {
  if (renderVersion < 4) return null;
  const match = /^v?(\d+(?:\.\d+){1,3})$/i.exec(item.raw);
  if (!match) return null;
  const version = match[1].split('.').map(Number);
  const sameLineIntent = /(?:release|릴리즈|버전)/i.test(line.text)
    || hasReleaseIntent(line.text, renderVersion);
  // A bare two-component decimal is commonly a measured value (for example
  // CPU 12.50%). It is a release only when the same clause says so explicitly.
  if (version.length === 2 && !/^v/i.test(item.raw) && !sameLineIntent) return null;

  const ancestors = bulletAncestorsAt(lines, line.index);
  const owner = /^\s*[-*+]\s+/.test(line.text)
    ? line.text.replace(/^\s*[-*+]\s+/, '')
    : [...ancestors].reverse().find(candidate => /(?:release|릴리즈|버전)/i.test(candidate.text)
      || hasReleaseIntent(candidate.text, renderVersion))?.text || line.text.trim();
  let stage = 'package';
  if (/(?:고객|발주처)[^\n]*(?:전달|납품)|(?:전달|납품)[^\n]*(?:고객|발주처)/.test(owner)) stage = 'customer_delivery';
  else if (/(?:장치|장비|보드)[^\n]*설치|설치[^\n]*(?:장치|장비|보드)/.test(owner)) stage = 'device_install';
  else if (/(?:병합|merge)/i.test(owner)) stage = 'merge';
  else if (/(?:빌드|build)/i.test(owner)) stage = 'package_build';

  const escaped = item.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const directPackage = owner.match(new RegExp(`(?:release\\s*:\\s*)?([A-Za-z][A-Za-z0-9_.-]{1,40})\\s*(?:를|을)?\\s*${escaped}`, 'i'));
  const rangePackage = owner.match(new RegExp(`([A-Za-z][A-Za-z0-9_.-]{1,40})\\s+v?\\d+(?:\\.\\d+){1,3}\\s*[~～-]\\s*${escaped}\\s*(?:릴리스|release)`, 'i'));
  const packageMatch = directPackage || rangePackage;
  const packageName = packageMatch?.[1].toLowerCase();
  const packageKey = packageName && !/^(?:release|version|package|build)$/.test(packageName)
    ? `package:${packageName}` : null;
  return { key: packageKey ? `${section.id}|${stage}|${packageKey}` : null, stage, version };
}

function releaseSourceClause(source, line, item, scalarFacts, lines, section, renderVersion) {
  // Strip the same source markers the Notion path strips, so a release claim
  // never renders "[Notion]" or "↳ 출처 요약:" as part of its text.
  const bullet = line.text.match(/^(\s*)[-*+]\s+(?:\[Notion\]\s+)?(.+)$/);
  const label = line.text.match(/^\s*↳\s*(?:출처 요약|목적|변경|검증|원인|수정)\s*:\s*/);
  const offset = bullet ? line.text.indexOf(bullet[2]) : (label?.[0].length ?? line.text.match(/^\s*/)[0].length);
  const span = semanticSpan(line, offset);
  if (!(span.start <= item.sourceLocation.start && item.sourceLocation.end <= span.end)) return null;
  const raw = source.slice(span.start, span.end);
  const remainder = raw.replace(item.raw, '').replace(/[\s.,:;()[\]{}·-]+/g, ' ').trim();
  const generic = /^(?:(?:릴리즈|release|버전|기준|정리|업데이트|갱신|맞춤|맞춘다|정보)\s*)+$/i;
  if (!/[가-힣]/.test(remainder) || generic.test(remainder)
    || TECHNICAL.test(raw) || NOT_READY.test(raw)
    || hasOpenStatus(raw, renderVersion) || extractVerdictOccurrences(raw).length
    || /(?:설치|배포|전달|납품|예정|계획)/.test(raw)) return null;
  if (bulletAncestorsAt(lines, item.sourceLocation.line - 1).some(ancestor =>
    !section.path.includes(ancestor.text)
    && (hasOpenStatus(ancestor.text, renderVersion)
      || extractVerdictOccurrences(ancestor.text).length
      || /(?:설치|배포|전달|납품|예정|계획|실패|완료)/.test(ancestor.text)))) return null;
  const facts = factsInside(scalarFacts, [span]);
  return { span, text: annotateSpan(source, span, facts, renderVersion) };
}

function releaseNotionSource(line, lines, { entriesByLine, provenance }) {
  const direct = entriesByLine.get(line.line);
  if (direct) return direct;

  const summary = line.text.match(/^([ \t]*)↳[ \t]*출처 요약[ \t]*:/);
  if (!summary) return undefined;
  if (provenance) {
    const binding = provenance.get(line.line);
    return binding?.kind === 'notion_summary' ? entriesByLine.get(binding.parentLine) : undefined;
  }

  // Legacy snapshots have no span metadata. Require the emitted direct-child indentation.
  const indent = summary[1].replace(/\t/g, '    ').length;
  const parent = bulletAncestorsAt(lines, line.index).find(ancestor => ancestor.indent === indent - 2);
  if (!parent) return undefined;
  const entry = entriesByLine.get(parent.index + 1);
  if (!entry) return undefined;
  const children = rawOwnedChildren(lines, parent.index + 1, parent.indent);
  return children?.some(child => child.line === line) ? entry : undefined;
}

function evidenceCandidates(source, lines, scalarFacts, sections, config, renderVersion, notion) {
  const evidence = buildTeamEvidenceFacts(source, scalarFacts);
  const evidenceKeys = new Set(evidence.map(item => `${item.sourceLocation.start}:${item.sourceLocation.end}`));
  for (const fact of scalarFacts) {
    if (!fact.sourceLocation || !/^v?\d+(?:\.\d+){1,3}/i.test(fact.raw)
      || evidenceKeys.has(`${fact.sourceLocation.start}:${fact.sourceLocation.end}`)) continue;
    const line = lines[fact.sourceLocation.line - 1];
    const raw = line?.text || '';
    if (hasReleaseIntent(raw, renderVersion)) {
      evidence.push({ type: 'release_version', raw: fact.raw,
        sourceLocation: fact.sourceLocation, sourceSectionPath: fact.sourceSectionPath });
    }
  }
  return evidence.flatMap(item => {
    const section = sectionForPath(sections, item.sourceSectionPath);
    if (!section) return [];
    const line = lines[item.sourceLocation.line - 1];
    if (!line) return [];
    if (item.type === 'measurement_claim') {
      const span = { start: item.sourceLocation.start, end: item.sourceLocation.end };
      if (!measurementContextIsIndependent(lines, item, section, config, renderVersion)) return [];
      const facts = factsInside(scalarFacts, [span]);
      return [{
        sectionId: section.id,
        spans: [span],
        projection: [{ depth: 0, text: annotateSpan(source, span, facts, renderVersion) }],
        sourceIds: [], meaningfulMeasurement: true,
      }];
    }
    const descriptor = releaseDescriptor(item, line, lines, section, renderVersion);
    if (renderVersion >= 4 && !descriptor) return [];
    const releaseIdentity = descriptor?.key ? {
      releaseKey: descriptor.key,
      releaseStage: descriptor.stage,
      releaseVersion: descriptor.version,
    } : {};
    const span = { start: item.sourceLocation.start, end: item.sourceLocation.end };
    const clause = releaseSourceClause(source, line, item, scalarFacts, lines, section, renderVersion);
    if (clause) {
      const owner = renderVersion >= 2 ? releaseNotionSource(line, lines, notion) : undefined;
      const sourceId = owner && samePath(owner.requiredPath, section.path) ? owner.id : undefined;
      return [{
        sectionId: section.id,
        spans: [clause.span],
        projection: [{ depth: 0, text: sourceId ? `${clause.text} [[source:${sourceId}]]` : clause.text }],
        sourceIds: sourceId ? [sourceId] : [], release: true, ...releaseIdentity,
      }];
    }
    const ancestorClause = releaseAncestorClause(source, lines, item, scalarFacts, section, renderVersion);
    if (ancestorClause) return [{
      sectionId: section.id,
      spans: [ancestorClause.span],
      projection: [{ depth: 0, text: ancestorClause.text }],
      sourceIds: [], release: true, ...releaseIdentity,
    }];
    const context = releaseComponentContext(source, lines, item, scalarFacts, section, renderVersion);
    if (!context) return [];
    const facts = factsInside(scalarFacts, [span]);
    const candidate = {
      sectionId: section.id,
      spans: [context.span, span],
      projection: [
        { depth: 0, text: `${context.text} 릴리즈 정보` },
        { depth: 1, text: `릴리즈 버전 ${annotateSpan(source, span, facts, renderVersion)}` },
      ],
      sourceIds: [], release: true, ...releaseIdentity,
    };
    const display = renderVersion >= 7 && releaseDisplay(source, lines, item, descriptor, candidate,
      { scalarFacts, section, config, renderVersion, notion });
    return [display ? { ...candidate, display } : candidate];
  });
}

function overlap(left, right) {
  return left.sourceSpans.some(a => right.sourceSpans.some(b => {
    if (!(a.start < b.end && b.start < a.end)) return false;
    const sharedReleaseContext = left.release && right.release
      && a.start === b.start && a.end === b.end && a.raw === b.raw
      && !/\bv?\d+(?:\.\d+){1,3}\b/i.test(a.raw);
    return !sharedReleaseContext;
  }));
}

function buildTeamSummaryRecords(snapshot, factCatalog, coverageCatalog, config,
  { renderVersion = TEAM_SUMMARY_RENDER_VERSION } = {}) {
  if (!snapshot || typeof snapshot.rawContent !== 'string' || !factCatalog || !coverageCatalog || !config) {
    fail('Snapshot, catalogs, and config are required');
  }
  if (!isTeamSummaryRenderVersion(renderVersion)) fail('Unsupported team summary render version');
  catalogHashesAreOwned(factCatalog, coverageCatalog);
  const source = normalizeFactSource(snapshot.rawContent);
  const lines = sourceLines(source);
  const heading = lines.find(line => /^####\s+/.test(line.text))?.text;
  if (!heading) fail('Summary heading is missing');
  const sections = coverageCatalog.sections.map(entry => ({
    id: entry.id,
    path: [...entry.requiredPath],
    headings: entry.requiredPath.map((part, index) => index === entry.requiredPath.length - 1
      ? `${part} [[source:${entry.id}]]` : part),
    sourceLine: entry.sourceLocation?.line,
  }));
  if (!sections.length || sections.some(section => section.path.length !== 1 || !section.sourceLine)) {
    fail('Team summary requires populated project-root coverage');
  }
  const scalarFacts = factCatalog.facts.filter(fact => !/^M\d{4}$/.test(fact.id));
  if (scalarFacts.length !== factCatalog.facts.length) fail('Team summary requires a scalar-only fact catalog');
  const emptySectionIds = new Set(renderVersion >= 2 ? sections
    .filter(section => hasProvablyNoSupportedSources(lines, section, config))
    .map(section => section.id) : []);
  const notion = {
    entriesByLine: new Map(coverageCatalog.items.map(entry => [entry.sourceLocation.line, entry])),
    provenance: Object.hasOwn(snapshot, 'sourceDetails') ? summarySourceLines(snapshot) : null,
  };
  const evidence = evidenceCandidates(source, lines, scalarFacts, sections, config, renderVersion, notion);
  const git = gitCandidates(source, lines, scalarFacts, sections, config, renderVersion);
  const candidates = [
    ...notionCandidates(source, lines, scalarFacts, notion, sections, config, renderVersion),
    ...git.filter(candidate => !candidate.queueChange),
    ...evidence,
    ...git.filter(candidate => candidate.queueChange),
  ].filter(candidate => !emptySectionIds.has(candidate.sectionId));
  for (const candidate of candidates) {
    const raw = candidate.spans.map(span => source.slice(span.start, span.end)).join('\n');
    const ownedFacts = factsInside(scalarFacts, candidate.spans);
    if (/(?:실측|측정)/.test(raw)
      && extractVerdictOccurrences(raw).length === 0
      && !hasOpenStatus(raw, renderVersion)
      && ownedFacts.some(fact => fact.type === 'measured_quantity'
        && !/(?:개|건|회|가지|번|차례)$/.test(fact.raw))) {
      candidate.meaningfulMeasurement = true;
    }
    for (const proof of evidence) {
      const contained = proof.spans.every(proofSpan => candidate.spans.some(span =>
        span.start <= proofSpan.start && proofSpan.end <= span.end));
      if (!contained) continue;
      if (proof.meaningfulMeasurement) candidate.meaningfulMeasurement = true;
      if (proof.release) {
        candidate.release = true;
        if (proof.releaseStage) {
          if (proof.releaseKey) candidate.releaseKey = proof.releaseKey;
          candidate.releaseStage = proof.releaseStage;
          candidate.releaseVersion = proof.releaseVersion;
        }
      }
    }
  }
  const readableSet = new Set(candidates.filter(candidate => candidateIsReadable(candidate, source, config,
    sections.find(section => section.id === candidate.sectionId), scalarFacts, renderVersion)));
  // A readable bundle is offered whole; its title alone would only invite dropping its explanation.
  const readableCandidates = [...readableSet]
    .filter(candidate => !(candidate.titleOnlyFor && readableSet.has(candidate.titleOnlyFor)));
  const records = readableCandidates.map((candidate, index) => {
    const sourceSpans = candidate.spans.map(span => ({
      start: span.start, end: span.end, raw: source.slice(span.start, span.end),
    }));
    const facts = factsInside(scalarFacts, candidate.spans);
    return {
      id: `R${String(index + 1).padStart(4, '0')}`,
      sectionId: candidate.sectionId,
      sourceSpans,
      factIds: facts.map(fact => fact.id),
      sourceIds: candidate.sourceIds,
      projection: candidate.projection,
      conflictingIds: [],
      ...(candidate.referenceSpans?.length ? { referenceSpans: candidate.referenceSpans.map(span => ({
        start: span.start, end: span.end, raw: source.slice(span.start, span.end), kind: span.kind,
      })) } : {}),
      ...(candidate.meaningfulMeasurement ? { meaningfulMeasurement: true } : {}),
      ...(candidate.release ? { release: true } : {}),
      ...(candidate.releaseNote ? { releaseNote: true } : {}),
      ...(candidate.queueChange ? { queueChange: true } : {}),
      ...(candidate.cpuComparison ? { cpuComparison: candidate.cpuComparison } : {}),
      ...(candidate.releaseStage ? {
        ...(candidate.releaseKey ? { releaseKey: candidate.releaseKey } : {}),
        releaseStage: candidate.releaseStage,
        releaseVersion: candidate.releaseVersion,
      } : {}),
    };
  });
  for (const record of records) {
    record.conflictingIds = records.filter(other => other !== record && (
      overlap(record, other)
      || (record.release && other.release && record.sectionId === other.sectionId
        && record.sourceSpans[0].raw === other.sourceSpans[0].raw)
    )).map(other => other.id);
  }
  // Which releases are offered, and which exclude each other, is settled above. Only the text of a
  // release changes here, and a title that another record already shows is not repeated.
  const shown = records.map((_record, index) => {
    const { display } = readableCandidates[index];
    if (!display) return null;
    const repeated = display.sentence && records.some((other, position) => !readableCandidates[position].display
      && other.sourceSpans.some(span => span.start < display.title.end && display.title.start < span.end));
    return display.sentence && !repeated ? display.sentence : display.short;
  });
  shown.forEach((display, index) => {
    if (!display) return;
    records[index].sourceSpans = display.spans.map(span => ({ ...span, raw: source.slice(span.start, span.end) }));
    records[index].factIds = factsInside(scalarFacts, display.spans).map(fact => fact.id);
    records[index].sourceIds = display.sourceIds;
    records[index].projection = display.projection;
  });
  if (sections.some(section => !records.some(record => record.sectionId === section.id)
    && !emptySectionIds.has(section.id))) {
    if (renderVersion < 4) fail('Every populated project root must contain an eligible immutable claim');
    throw Object.assign(new Error('Every populated project root must contain an eligible immutable claim'), {
      code: 'TEAM_SUMMARY_RECORDS_INVALID',
      hasProtectedEvidence: protectedTeamSummaryGroups({ renderVersion, sections, records }).length > 0,
    });
  }
  const payload = {
    schemaVersion: 2,
    profile: TEAM_SUMMARY_PROFILE,
    renderVersion,
    snapshotHash: snapshot.contentHash,
    catalogHash: factCatalog.catalogHash,
    coverageCatalogHash: coverageCatalog.coverageCatalogHash,
    heading,
    sections: sections.map(({ sourceLine: _sourceLine, ...section }) => ({
      ...section,
      ...(renderVersion >= 2 && emptySectionIds.has(section.id) ? { noSupportedSources: true } : {}),
    })),
    records,
  };
  return { ...payload, recordsHash: hashObject(payload) };
}

function stripCodeFence(text) {
  const match = /^[ \t\r\n]*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```[ \t\r\n]*$/.exec(text);
  return match ? match[1] : text;
}

function compareReleaseVersion(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] || 0) - (right[index] || 0);
    if (difference) return difference;
  }
  return 0;
}

function hasExplicitPackageIdentity(record) {
  return typeof record.releaseKey === 'string' && /\|package:[^|]+$/.test(record.releaseKey);
}

function latestEquivalentRelease(record, allRecords, requiredProperty) {
  if (!hasExplicitPackageIdentity(record) || !Array.isArray(record.releaseVersion)) return record;
  const latest = allRecords.filter(candidate => candidate.releaseKey === record.releaseKey
    && candidate.releaseStage === record.releaseStage
    && Array.isArray(candidate.releaseVersion))
    .reduce((latest, candidate) => compareReleaseVersion(candidate.releaseVersion, latest.releaseVersion) > 0
      ? candidate : latest, record);
  return requiredProperty && !latest[requiredProperty] ? record : latest;
}

function releaseStagePriority(stage) {
  return ({ package: 0, merge: 1, package_build: 2, device_install: 3, customer_delivery: 4 })[stage] ?? 5;
}

function requiredProductReleaseSections(records) {
  return records.renderVersion >= 4 ? records.sections.filter(section =>
    /^(?:PIM|Wireless Lan)$/.test(section.path[0])
    && records.records.some(record => record.sectionId === section.id
      && record.release && hasExplicitPackageIdentity(record))) : [];
}

function representativeRelease(records, sectionId, chosen) {
  return [...new Map(records.records
    .filter(candidate => candidate.sectionId === sectionId && candidate.release
      && hasExplicitPackageIdentity(candidate))
    .map(candidate => {
      const record = latestEquivalentRelease(candidate, records.records);
      return [record.id, record];
    })).values()]
    .sort((left, right) => releaseStagePriority(left.releaseStage) - releaseStagePriority(right.releaseStage))
    .find(candidate => canAdd(candidate, chosen));
}

function protectedTeamSummaryGroups(records) {
  if (records.renderVersion < 6) return [];
  const releaseSections = new Set(requiredProductReleaseSections(records).map(section => section.id));
  const groups = [];
  for (const section of records.sections) {
    const scoped = records.records.filter(record => record.sectionId === section.id);
    const add = (kind, candidates) => {
      if (candidates.length) groups.push({ kind, sectionId: section.id, candidates });
    };
    if (releaseSections.has(section.id)) {
      add('product_release', scoped.filter(record => record.release && hasExplicitPackageIdentity(record))
        .map(record => latestEquivalentRelease(record, records.records))
        .sort((a,b) => releaseStagePriority(a.releaseStage) - releaseStagePriority(b.releaseStage)));
    }
    if (/^(?:PIM|Wireless Lan)$/.test(section.path[0])) {
      add('release_change', scoped.filter(record => record.releaseNote && !record.queueChange));
    }
    add('queue', scoped.filter(record => record.queueChange));
    add('video', scoped.filter(record => record.cpuComparison === 'video'));
    add('capture', scoped.filter(record => record.cpuComparison === 'capture'));
  }
  return groups;
}

function assertProtectedTeamSummaryResults(records, selection) {
  const selected = new Set(selection.sections.flatMap(section =>
    section.groups.flatMap(group => group.items.map(item => item.id))));
  const missing = protectedTeamSummaryGroups(records).filter(group =>
    !group.candidates.some(record => selected.has(record.id)));
  if (missing.length) fail(`Missing required summary evidence (${missing.map(group => group.kind).join(', ')})`,
    'TEAM_SUMMARY_SELECTION_INVALID');
}

function parseTeamSummarySelection(text, records, leaderHighlight = {}) {
  let value;
  try { value = JSON.parse(stripCodeFence(String(text))); } catch { fail('Selection must be one JSON object', 'TEAM_SUMMARY_SELECTION_INVALID'); }
  const invalid = message => fail(message, 'TEAM_SUMMARY_SELECTION_INVALID');
  if (!exactKeys(value, ['sections']) || !Array.isArray(value.sections)) invalid('Expected sections only');
  const byId = new Map(records.records.map(record => [record.id, record]));
  const seenSections = new Set();
  const selected = new Set();
  const sectionCounts = new Map();
  let highlighted = 0;
  for (const section of value.sections) {
    if (!exactKeys(section, ['id', 'groups'])) invalid('Expected section ID and groups only');
    const recordSection = records.sections.find(entry => entry.id === section.id);
    if (seenSections.has(section.id) || !recordSection) invalid('Unknown or duplicate section');
    seenSections.add(section.id);
    if (recordSection.noSupportedSources === true) {
      if (!Array.isArray(section.groups) || section.groups.length !== 0) invalid('Expected an empty proven source section');
      continue;
    }
    if (!Array.isArray(section.groups) || !section.groups.length || section.groups.length > 4) invalid('Expected one to four groups');
    const themes = new Set();
    let sectionCount = 0;
    for (const group of section.groups) {
      if (!exactKeys(group, ['theme', 'items']) || typeof group.theme !== 'string'
        || !Object.hasOwn(THEMES, group.theme) || themes.has(group.theme)) invalid('Unknown or duplicate theme');
      themes.add(group.theme);
      if (!Array.isArray(group.items) || !group.items.length) invalid('Expected source items');
      for (const item of group.items) {
        if (!exactKeys(item, ['id', 'highlight']) || typeof item.id !== 'string'
          || typeof item.highlight !== 'boolean') invalid('Expected ID and boolean highlight only');
        const requested = byId.get(item.id);
        const record = requested && records.renderVersion >= 4
          ? latestEquivalentRelease(requested, records.records,
            requested.meaningfulMeasurement ? 'meaningfulMeasurement' : undefined) : requested;
        if (record) item.id = record.id;
        if (!record || record.sectionId !== section.id || selected.has(item.id)) invalid('Unknown, moved, or duplicate record');
        if ([...selected].some(id => record.conflictingIds.includes(id))) invalid('Overlapping or conflicting records');
        selected.add(item.id);
        sectionCount += 1;
        if (item.highlight) {
          highlighted += 1;
          if (leaderHighlight.enabled !== true
            || (leaderHighlight.maxLines > 0 && highlighted > leaderHighlight.maxLines)) invalid('Highlight policy exceeded');
        }
      }
    }
    if (sectionCount > 5) invalid('A project root may contain at most five records');
    sectionCounts.set(section.id, sectionCount);
  }
  if (seenSections.size !== records.sections.length) invalid('Missing project root');
  if (records.renderVersion >= 4) {
    for (const required of requiredProductReleaseSections(records)) {
      if ([...selected].some(id => {
        const record = byId.get(id);
        return record.sectionId === required.id && record.release && hasExplicitPackageIdentity(record);
      })) continue;
      const section = value.sections.find(entry => entry.id === required.id);
      const unqualified = section.groups.flatMap(group => group.items).find(item => {
        const record = byId.get(item.id);
        return record.release && !hasExplicitPackageIdentity(record) && !record.meaningfulMeasurement;
      });
      const record = representativeRelease(records, required.id,
        [...selected].filter(id => id !== unqualified?.id).map(id => byId.get(id)));
      if (!record) invalid('Selection must include an eligible release for each product project');
      if (unqualified) {
        // An unnamed release does not identify the product package. Use the
        // independently supported representative without asserting equivalence.
        selected.delete(unqualified.id);
        unqualified.id = record.id;
        selected.add(record.id);
        continue;
      }
      if (selected.size >= 12 || (sectionCounts.get(required.id) || 0) >= 5) {
        invalid('Selection must include an eligible release for each product project');
      }
      let group = section.groups.find(entry => entry.theme === 'delivery');
      if (!group) {
        if (section.groups.length >= 4) invalid('Selection must include an eligible release for each product project');
        group = { theme: 'delivery', items: [] };
        section.groups.push(group);
      }
      group.items.push({ id: record.id, highlight: false });
      selected.add(record.id);
      sectionCounts.set(required.id, (sectionCounts.get(required.id) || 0) + 1);
    }
  }
  if (selected.size > 12) invalid('At most twelve records may be selected');
  if (records.renderVersion >= 5) {
    for (const section of value.sections) {
      const topics = records.renderVersion >= 6
        ? [["queue", "delivery"], ["video", "verification"], ["capture", "verification"]]
        : [["queue", "delivery"]];
      for (const [kind, theme] of topics) {
        const notes = records.records.filter(record => record.sectionId === section.id
          && (record.queueChange ? 'queue' : record.cpuComparison) === kind);
        if (!notes.length || notes.some(record => selected.has(record.id))) continue;
        const atCapacity = selected.size === 12 || sectionCounts.get(section.id) === 5;
        const replaceable = atCapacity ? section.groups.flatMap(group => group.items).findLast(item => {
          const record = byId.get(item.id);
          return !item.highlight && !record.release && !record.meaningfulMeasurement && !record.releaseNote && !record.cpuComparison;
        }) : undefined;
        if (atCapacity && !replaceable) continue;
        const chosen = [...selected].filter(id => id !== replaceable?.id).map(id => byId.get(id));
        const note = notes.find(record => canAdd(record, chosen));
        if (!note) continue;
        if (replaceable) {
          selected.delete(replaceable.id);
          replaceable.id = note.id;
        } else {
          let group = section.groups.find(entry => entry.theme === theme);
          if (!group) {
            group = { theme, items: [] };
            section.groups.push(group);
          }
          group.items.push({ id: note.id, highlight: false });
          sectionCounts.set(section.id, sectionCounts.get(section.id) + 1);
        }
        selected.add(note.id);
      }
    }
  }
  for (const property of ['meaningfulMeasurement', 'release']) {
    if (records.records.some(record => record[property])
      && ![...selected].some(id => byId.get(id)[property])) invalid(`Selection must include an eligible ${property} record`);
  }
  return value;
}

function canAdd(record, chosen) {
  return !chosen.some(existing => existing.id === record.id
    || record.conflictingIds.includes(existing.id));
}

function buildTeamSummaryFallbackSelection(records, leaderHighlight = {}, { protectResults = false } = {}) {
  const chosen = [];
  // Sealed v1-v3 selections keep the deterministic order they were sealed with.
  const current = records.renderVersion >= 4;
  const hasSpace = sectionId => chosen.length < 12 && chosen.filter(record => record.sectionId === sectionId).length < 5;
  if (protectResults) {
    for (const group of protectedTeamSummaryGroups(records)) {
      if (group.candidates.some(record => chosen.includes(record))
        || !hasSpace(group.sectionId)) continue;
      const record = group.candidates.find(candidate => canAdd(candidate, chosen));
      if (record) chosen.push(record);
    }
  }
  if (!current) {
    for (const property of ['meaningfulMeasurement', 'release']) {
      const record = records.records.find(candidate => candidate[property] && canAdd(candidate, chosen));
      if (record) chosen.push(record);
    }
  } else {
    for (const candidate of records.records) {
      if (chosen.some(record => record.meaningfulMeasurement)) break;
      if (!candidate.meaningfulMeasurement) continue;
      const record = latestEquivalentRelease(candidate, records.records, 'meaningfulMeasurement');
      if (hasSpace(record.sectionId) && canAdd(record, chosen)) {
        chosen.push(record);
        break;
      }
    }
    for (const section of requiredProductReleaseSections(records)) {
      if (!hasSpace(section.id) || chosen.some(record => record.sectionId === section.id
        && record.release && hasExplicitPackageIdentity(record))) continue;
      const record = representativeRelease(records, section.id, chosen);
      if (record) chosen.push(record);
    }
    if (!chosen.some(record => record.release)) {
      for (const candidate of records.records) {
        if (!candidate.release) continue;
        const record = latestEquivalentRelease(candidate, records.records);
        if (hasSpace(record.sectionId) && canAdd(record, chosen)) {
          chosen.push(record);
          break;
        }
      }
    }
  }
  for (const section of records.sections) {
    if (section.noSupportedSources === true) continue;
    const available = current ? [...new Map(records.records
      .filter(candidate => candidate.sectionId === section.id)
      .map(candidate => {
        const record = latestEquivalentRelease(candidate, records.records,
          candidate.meaningfulMeasurement ? 'meaningfulMeasurement' : undefined);
        return [record.id, record];
      })).values()] : records.records.filter(candidate => candidate.sectionId === section.id);
    const target = Math.min(3, available.length);
    const note = current ? available.find(record => record.releaseNote && canAdd(record, chosen)) : undefined;
    for (const record of note ? [note, ...available] : available) {
      if (chosen.length >= 12
        || chosen.filter(candidate => candidate.sectionId === section.id).length >= target) break;
      if (canAdd(record, chosen)) chosen.push(record);
    }
    if (!chosen.some(record => record.sectionId === section.id)) {
      fail(`No deterministic fallback claim for ${section.path.join(' / ')}`);
    }
  }
  const selection = { sections: records.sections.map(section => ({
    id: section.id,
    groups: section.noSupportedSources === true ? [] : [{
      theme: 'verification',
      items: chosen.filter(record => record.sectionId === section.id)
        .map(record => ({ id: record.id, highlight: false })),
    }],
  })) };
  return parseTeamSummarySelection(JSON.stringify(selection), records, leaderHighlight);
}

function renderTeamSummarySelection(records, selection, options = {}) {
  const renderVersion = options.renderVersion ?? records.renderVersion;
  if (!isTeamSummaryRenderVersion(renderVersion) || renderVersion !== records.renderVersion) {
    fail('Team summary render version mismatch');
  }
  const valid = parseTeamSummarySelection(JSON.stringify(selection), records, options.leaderHighlight || {});
  const byId = new Map(records.records.map(record => [record.id, record]));
  const bySection = new Map(valid.sections.map(section => [section.id, section]));
  const lines = [records.heading, ''];
  if (options.fallback) lines.push('> 원문 기반 대체 보고서 (AI 항목 선택을 사용하지 않음)', '');
  const renderedSourceIds = new Set();
  let previousPath = [];
  for (const section of records.sections) {
    let shared = 0;
    while (shared < section.path.length && previousPath[shared] === section.path[shared]) shared += 1;
    for (let index = shared; index < section.path.length; index += 1) {
      lines.push(`${'  '.repeat(index)}- ${section.headings[index]}`);
    }
    previousPath = section.path;
    if (section.noSupportedSources === true) {
      lines.push(`${'  '.repeat(section.path.length)}- 팀 주간보고에 포함할 항목 없음`);
      continue;
    }
    for (const group of bySection.get(section.id).groups) {
      lines.push(`${'  '.repeat(section.path.length)}- ${options.fallback ? '원문 발췌' : THEMES[group.theme]}`);
      for (const item of group.items) {
        const record = byId.get(item.id);
        record.projection.forEach((part, index) => {
          const text = renderVersion >= 2 ? part.text.replace(/ ?\[\[source:(N\d{4})\]\]/g, (marker, id) => {
            if (!record.sourceIds.includes(id)) return marker;
            if (renderedSourceIds.has(id)) return '';
            renderedSourceIds.add(id);
            return marker;
          }) : part.text;
          const body = item.highlight && index === 0 ? `<u>${text}</u>` : text;
          lines.push(`${'  '.repeat(section.path.length + 1 + part.depth)}- ${body}`);
        });
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

// Listing every pair makes the prompt grow with the square of a source's records.
// Every pair inside a group conflicts, so the groups state the same rule in fewer characters.
function conflictGroups(records) {
  const conflicts = new Map(records.map(record => [record.id, new Set(record.conflictingIds)]));
  const covered = new Set();
  const groups = [];
  for (const record of records) {
    for (const other of record.conflictingIds) {
      if (covered.has(`${record.id} ${other}`)) continue;
      const group = [record.id, other];
      for (const id of record.conflictingIds) {
        if (id !== other && group.every(member => conflicts.get(member).has(id))) group.push(id);
      }
      for (const left of group) for (const right of group) covered.add(`${left} ${right}`);
      groups.push({ sectionId: record.sectionId, ids: group.sort() });
    }
  }
  return groups;
}

function buildTeamSummaryPrompt(records, config) {
  const policy = config.reportFilter?.leaderHighlight || {};
  const teamGuidance = typeof config.reportFilter?.teamReport?.guidance === 'string'
    ? config.reportFilter.teamReport.guidance.trim() : '';
  const highlightGuidance = typeof policy.guidance === 'string' ? policy.guidance.trim() : '';
  const max = policy.enabled === true && policy.maxLines > 0
    ? `highlight=true는 전체 최대 ${policy.maxLines}개다.`
    : 'highlight는 모두 false다.';
  // Prompts for sealed v1-v3 records keep their original text.
  const current = records.renderVersion >= 4;
  const requiredReleaseRoots = requiredProductReleaseSections(records)
    .map(section => section.path[0]);
  const groups = current ? conflictGroups(records.records) : [];
  const groupsOf = section => groups.filter(group => group.sectionId === section.id).map(group => group.ids);
  const source = records.sections.map(section => ({
    id: section.id,
    path: section.path,
    ...(records.renderVersion >= 2 && section.noSupportedSources === true
      ? { noSupportedSources: true } : {}),
    ...(groupsOf(section).length ? { exclusiveGroups: groupsOf(section) } : {}),
    records: records.records.filter(record => record.sectionId === section.id).map(record => ({
      id: record.id,
      projection: record.projection.map(part => {
        // A prose parenthesis after a generated reference is not a Markdown link.
        // Quote the brackets for the link scan, then restore the reference syntax.
        const preview = current
          ? part.text.replace(/\[\[((?:fact|source):[A-Z]\d{4,})\]\]/g, '\\[\\[$1\\]\\]')
          : part.text;
        const projected = projectBalancedMarkdownDestinations(preview, false);
        if (projected.limitExceeded) fail('Reference preview is ambiguous');
        const text = current
          ? projected.text.replace(/\\\[\\\[((?:fact|source):[A-Z]\d{4,})\\\]\\\]/g, '[[$1]]')
          : projected.text;
        return { ...part, text: text.replace(/\bhttps?:\/\/[^\s<>"'`]+/gi, '[URL omitted]') };
      }),
      ...(current ? {} : { conflictingIds: record.conflictingIds }),
      meaningfulMeasurement: record.meaningfulMeasurement === true,
      release: record.release === true,
      ...(current && record.releaseNote ? { releaseNote: true } : {}),
      ...(current && record.queueChange ? { queueChange: true } : {}),
      ...(current && record.cpuComparison ? { cpuComparison: record.cpuComparison } : {}),
    })),
  }));
  return `팀 주간보고에 실을 보호 근거 묶음을 선택하고 테마로 구성한다.\n`
    + `JSON 객체 하나만 출력한다. 원문을 고치거나 새 문장을 쓰지 않는다.\n`
    + `허용 theme: stability, implementation, verification, delivery.\n`
    + `${records.renderVersion >= 2
      ? 'noSupportedSources=true가 아닌 프로젝트 root에서 1~5개, 전체 12개 이하를 고른다. 사용 가능한 의미 있는 측정과 릴리즈는 각각 최소 하나 포함한다.\n'
      : '각 프로젝트 root에서 1~5개, 전체 12개 이하를 고른다. 사용 가능한 의미 있는 측정과 릴리즈는 각각 최소 하나 포함한다.\n'}`
    + `${requiredReleaseRoots.length
      ? `${requiredReleaseRoots.join(', ')} root는 release=true 레코드를 각각 최소 하나 포함한다.\n` : ''}`
    + (current && records.records.some(record => record.releaseNote)
      ? 'releaseNote=true는 버전이 확인된 변경 기록이다. 고객이 쓰는 동작이 달라졌다면 버전 번호와 함께 그 변경을 우선한다.\n'
      : '')
    + (current && records.records.some(record => record.queueChange)
      ? 'queueChange=true는 적용 조건과 패킷 수의 변경 전후가 확인된 기록이다. 해당 프로젝트에서 이 변경을 먼저 고른다.\n' : '')
    + (current && records.records.some(record => record.cpuComparison)
      ? '영상과 사진 캡처 CPU 실측을 구분하고 보드 전체 4코어 결과와 시험 조건을 함께 선택한다.\n' : '')
    + `모든 project root ID를 정확히 한 번 포함하고, 같은 project 안에서 theme은 중복할 수 없다. ${current
      ? '같은 exclusiveGroups 묶음에 있는 ID는 동시에 선택하지 않는다.' : 'conflictingIds 관계의 ID는 동시에 선택하지 않는다.'}\n`
    + `${records.renderVersion >= 2 ? 'noSupportedSources=true인 root만 groups를 빈 배열로 출력한다.\n' : ''}`
    + `선택 우선순위에만 적용하며 원문 추가·삭제·재작성 권한이 아니다. 개인 AI 도구·비공개 운영 메모보다 팀 제품·고객 영향·검증 결과를 우선한다.\n`
    + `${teamGuidance ? `팀 보고 선택 기준: ${teamGuidance}\n` : ''}`
    + `${highlightGuidance ? `강조 선택 기준: ${highlightGuidance}\n` : ''}`
    + `${max}\n출력 형식: {"sections":[{"id":"C0001","groups":[{"theme":"verification","items":[{"id":"R0001","highlight":false}]}]}]}\n`
    + `원본 레코드:\n${JSON.stringify(source)}\n`;
}

module.exports = {
  TEAM_SUMMARY_PROFILE,
  TEAM_SUMMARY_RENDER_VERSION,
  isTeamSummaryRenderVersion,
  buildTeamSummaryRecords,
  buildTeamSummaryPrompt,
  parseTeamSummarySelection,
  protectedTeamSummaryGroups,
  assertProtectedTeamSummaryResults,
  buildTeamSummaryFallbackSelection,
  renderTeamSummarySelection,
};
