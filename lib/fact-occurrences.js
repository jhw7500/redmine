const CANDIDATE_PRIORITY = {
  system: 0,
  test_result: 1,
  test_verdict: 1,
  reference_number: 2,
  named_version: 2,
  counted_quantity: 3,
  hexadecimal: 4,
  percentage: 5,
  dimension: 6,
  scientific_notation: 7,
  shared_unit_slash: 8,
  supported_unit: 8,
  attached_unit: 9,
  iso_date: 10,
  version: 11,
  alphanumeric_identifier: 12,
  ratio: 13,
  bare_number: 14,
};

const VERSION_CORE_SOURCE = String.raw`\d+(?:\.\d+){1,3}`;
const DECIMAL_NUMBER_SOURCE = String.raw`\d+(?:\.\d+)?`;
// A grouped value immediately after an earlier token separator belongs to the
// existing ratio, reference, version, or identifier grammar. Let that grammar
// keep its split, including the terminal plain quantity or unit.
const SIGNED_GROUPED_QUANTITY_SOURCE =
  String.raw`(?:(?<![-+/.,#A-Za-z0-9_])[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)`;
const VERSION_SUFFIX_SOURCE = String.raw`(?:[A-Za-z][A-Za-z0-9]*)?(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?(?:\+[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?`;
const NAMED_VERSION_TOKEN_SOURCE = String.raw`v?${VERSION_CORE_SOURCE}${VERSION_SUFFIX_SOURCE}`;
const FLEXIBLE_VERSION_TOKEN_SOURCE = String.raw`(?:v|[+-])?${VERSION_CORE_SOURCE}${VERSION_SUFFIX_SOURCE}`;
const NAMED_VERSION_PATTERN = new RegExp(
  String.raw`\b(GLIBC|wpa_supplicant)[ \t]+(${NAMED_VERSION_TOKEN_SOURCE}(?:[ \t]*\/[ \t]*${NAMED_VERSION_TOKEN_SOURCE})?)(?![\w.+-])`,
  "g"
);
const VERSION_RANGE_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9_])${FLEXIBLE_VERSION_TOKEN_SOURCE}[ \t]*\/[ \t]*${FLEXIBLE_VERSION_TOKEN_SOURCE}(?![\w.+-])`,
  "gi"
);

// English prose cannot be parsed reliably with suffix heuristics (`reports` may
// be a plural noun or a verb). Keep the supported report vocabulary explicit so
// unknown prose remains a bare-number fact instead of causing false rejections.
const ENGLISH_QUANTITY_TARGET_HEADS = new Set([
  "address", "addresses", "aircraft", "alias", "aliases", "bug", "bugs", "build", "builds",
  "case", "cases", "child", "children", "commit", "commits", "container", "containers",
  "core", "cores", "day", "days", "error", "errors", "failure", "failures", "file", "files",
  "fish", "folder", "folders", "foot", "feet", "gain", "gains", "gas", "gases", "goose", "geese",
  "hour", "hours", "image", "images", "issue", "issues", "item", "items", "lens", "lenses",
  "loss", "losses", "man", "men", "mapping", "mappings", "minute", "minutes", "mice", "mouse",
  "month", "months", "people", "person", "pipeline", "pipelines", "port", "ports", "project", "projects",
  "release", "releases", "repo", "repos", "report", "reports", "repository", "repositories",
  "request", "requests", "scenario", "scenarios", "second", "seconds", "sensor", "sensors",
  "server", "servers", "success", "successes", "summary", "summaries", "task", "tasks", "test", "tests",
  "thread", "threads", "ticket", "tickets", "tooth", "teeth", "user", "users", "warning", "warnings",
  "week", "weeks", "woman", "women", "year", "years",
]);
const ENGLISH_QUANTITY_CONTEXT_WORDS = new Set([
  "add", "added", "allocate", "allocated", "build", "built", "check", "checked", "collect", "collected",
  "compare", "compared", "complete", "completed", "configure", "configured", "copy", "copied", "count", "counted",
  "create", "created", "delete", "deleted", "deploy", "deployed", "execute", "executed", "find", "found",
  "fix", "fixed", "generate", "generated", "handle", "handled", "has", "have", "had", "list", "listed",
  "make", "made", "merge", "merged", "observe", "observed", "process", "processed", "publish", "published",
  "read", "record", "recorded", "remove", "removed", "report", "reported", "resolve", "resolved", "retire", "retired",
  "retry", "retried", "review", "reviewed", "run", "ran", "scan", "scanned", "send", "sent", "test", "tested",
  "track", "tracked", "update", "updated", "validate", "validated", "verify", "verified", "write", "wrote",
]);
const ENGLISH_QUANTITY_LEADING_CONTEXT_WORDS = new Set([
  "add", "allocate", "build", "check", "collect", "compare", "complete", "configure", "copy", "count", "create",
  "delete", "deploy", "execute", "find", "fix", "generate", "handle", "list", "make", "merge", "observe", "process",
  "publish", "read", "record", "remove", "report", "resolve", "retire", "retry", "review", "run", "scan", "send",
  "test", "track", "update", "validate", "verify", "write",
]);
const ENGLISH_QUANTITY_CONTEXT_CONNECTORS = new Set([
  "a", "about", "after", "almost", "approximately", "around", "as", "at", "between", "exactly", "few", "fewer",
  "greater", "least", "less", "many", "maximum", "minimum", "more", "most", "nearly", "no", "of", "only",
  "over", "roughly", "than", "to", "under", "up",
]);
const ENGLISH_QUANTITY_COMPOUND_HEADS = [
  ["alias", "mapping"],
  ["image", "processing", "pipeline"],
];

function hasEnglishQuantityContext(source, start) {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const prefix = source
    .slice(lineStart, start)
    .replace(/^\s*(?:[-*+]\s+)?/, "")
    .trim();
  if (!prefix || /:$/.test(prefix)) return true;

  const words = prefix.match(/[A-Za-z]+(?:-[A-Za-z]+)*/g) || [];
  let contextIndex = words.length - 1;
  while (
    contextIndex >= 0
    && ENGLISH_QUANTITY_CONTEXT_CONNECTORS.has(words[contextIndex].toLowerCase())
  ) {
    contextIndex -= 1;
  }
  if (contextIndex < 0) return false;
  const contextWord = words[contextIndex].toLowerCase();
  if (!ENGLISH_QUANTITY_CONTEXT_WORDS.has(contextWord)) return false;
  return !ENGLISH_QUANTITY_LEADING_CONTEXT_WORDS.has(contextWord)
    || words.slice(0, contextIndex).every((word) => word.toLowerCase() === "please");
}

function extractEnglishQuantityTarget(phraseSurface) {
  const tokens = phraseSurface.trim().split(/[ \t]+/);
  const normalizedTokens = tokens.map((token) => token.toLowerCase());
  const firstHeadIndex = normalizedTokens.findIndex((token) =>
    ENGLISH_QUANTITY_TARGET_HEADS.has(token)
  );
  if (firstHeadIndex < 0) return null;

  let targetIndex = firstHeadIndex;
  for (const compound of ENGLISH_QUANTITY_COMPOUND_HEADS) {
    if (compound.every((token, offset) => normalizedTokens[firstHeadIndex + offset] === token)) {
      targetIndex = firstHeadIndex + compound.length - 1;
      break;
    }
  }

  while (ENGLISH_QUANTITY_TARGET_HEADS.has(normalizedTokens[targetIndex + 1])) {
    targetIndex += 1;
  }
  return tokens[targetIndex];
}

// SI base/derived units and common prefixed forms are generated as a family so a
// missing one-off allowlist entry (for example mAh, µF, px) cannot expose the suffix.
// 2022 SI prefix set: quecto..quetta, with ASCII `u` accepted for micro.
const SI_PREFIX_SOURCE = "(?:da|[qryzafpnumcdhkMGTPEZYRQ]|µ|μ)?";
const SI_UNIT_BODY_SOURCE = "(?:byte|bit|mol|kat|rad|sr|Bq|Gy|Sv|Wb|Ah|Wh|Hz|Pa|eV|Da|ohm|ppi|px|pt|lm|lx|cd|[AVWΩFHJNCSTKmsgLB])";
// `as`(atto-second), `am`(atto-metre)는 공백 뒤에서 영어 접속사/시간표기와 충돌한다.
// 붙여 쓴 `10as`/`10am`은 generic attached-unit grammar가 계속 보호한다.
const SI_PREFIXED_UNIT_SOURCE = `(?!a(?:m|s)(?![A-Za-z0-9_⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻^]))${SI_PREFIX_SOURCE}${SI_UNIT_BODY_SOURCE}`;
const LEGACY_SUPPORTED_UNITS = [
  "Tbps", "Gbps", "Mbps", "Kbps", "bps", "fps", "pps", "rpm", "dpi",
  "bytes", "byte", "bits", "bit", "GiB", "MiB", "KiB", "TB", "GB", "MB", "KB", "B",
  "GHz", "MHz", "kHz", "Hz", "ns", "us", "µs", "μs", "ms", "sec", "min", "hr", "s", "h",
  "kWh", "mWh", "Wh", "mV", "kV", "V", "µA", "μA", "uA", "mA", "kA", "A",
  "mW", "kW", "MW", "W", "MΩ", "kΩ", "Ω", "ohm",
  "MPa", "kPa", "Pa", "bar", "mbar", "psi", "psia", "psig", "atm", "Torr", "mmHg", "inHg",
  "dBm", "dB", "mm", "cm", "km", "mg", "kg", "lux", "lm", "m", "g", "N",
  "°C", "°F", "℃", "℉", "K", "초", "분", "시간", "건", "개", "회", "가지", "번", "차례",
];
function asciiCaseInsensitiveLiteralSource(value) {
  return Array.from(value, (character) => {
    if (/[A-Za-z]/.test(character)) {
      return `[${character.toLowerCase()}${character.toUpperCase()}]`;
    }
    return character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("");
}
// The historical allowlist accepted ASCII case variants (FPS, Mhz, OHM). Keep
// that compatibility local instead of making the case-sensitive SI grammar global-i.
const LEGACY_SUPPORTED_UNIT_SOURCE = LEGACY_SUPPORTED_UNITS
  .map(asciiCaseInsensitiveLiteralSource)
  .join("|");
const SUPPORTED_UNIT_ATOM_SOURCE = `${SI_PREFIXED_UNIT_SOURCE}|${LEGACY_SUPPORTED_UNIT_SOURCE}`;
const HORIZONTAL_SPACE_SOURCE = "[\\t\\p{Zs}]";
const UNICODE_WORD_CHARACTER_SOURCE = "[\\p{L}\\p{M}\\p{N}_]";
const ASCII_IDENTIFIER_CHARACTER_SOURCE = "[A-Za-z0-9_-]";
const UNIT_EXPONENT_SOURCE = "(?:\\^[+-]?\\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+)?";
const SUPPORTED_UNIT_TERM_SOURCE = `(?:${SUPPORTED_UNIT_ATOM_SOURCE})${UNIT_EXPONENT_SOURCE}`;
const SUPPORTED_UNIT_SOURCE = `${SUPPORTED_UNIT_TERM_SOURCE}(?:${HORIZONTAL_SPACE_SOURCE}*(?:\\/|[·⋅×])${HORIZONTAL_SPACE_SOURCE}*${SUPPORTED_UNIT_TERM_SOURCE})*`;

const SCIENTIFIC_WITH_UNIT_PATTERN = new RegExp(
  `(?<!${UNICODE_WORD_CHARACTER_SOURCE})${SIGNED_GROUPED_QUANTITY_SOURCE}[eE][+-]?\\d+(?:${HORIZONTAL_SPACE_SOURCE}*(?:${SUPPORTED_UNIT_SOURCE})|[A-Za-z]+)(?!${UNICODE_WORD_CHARACTER_SOURCE})`,
  "gu"
);
const SUPPORTED_UNIT_PATTERN = new RegExp(
  `(?<!${UNICODE_WORD_CHARACTER_SOURCE})${SIGNED_GROUPED_QUANTITY_SOURCE}${HORIZONTAL_SPACE_SOURCE}*(?:${SUPPORTED_UNIT_SOURCE})(?!${UNICODE_WORD_CHARACTER_SOURCE})`,
  "gu"
);
const CONNECTED_POSITIVE_UNIT_PATTERN = new RegExp(
  `(?<=${UNICODE_WORD_CHARACTER_SOURCE})\\+${DECIMAL_NUMBER_SOURCE}${HORIZONTAL_SPACE_SOURCE}*(?:${SUPPORTED_UNIT_SOURCE})(?!${UNICODE_WORD_CHARACTER_SOURCE})`,
  "gu"
);
const MARKER_SUFFIX_UNIT_PATTERN = new RegExp(
  `${SIGNED_GROUPED_QUANTITY_SOURCE}${HORIZONTAL_SPACE_SOURCE}*(?:${SUPPORTED_UNIT_SOURCE})(?!${UNICODE_WORD_CHARACTER_SOURCE})`,
  "gu"
);
const SHARED_UNIT_SLASH_PATTERN = new RegExp(
  `(?<!${UNICODE_WORD_CHARACTER_SOURCE})[+-]?\\d+(?:\\.\\d+)?${HORIZONTAL_SPACE_SOURCE}*\\/${HORIZONTAL_SPACE_SOURCE}*[+-]?\\d+(?:\\.\\d+)?${HORIZONTAL_SPACE_SOURCE}*(?:${SUPPORTED_UNIT_SOURCE})(?!${UNICODE_WORD_CHARACTER_SOURCE})`,
  "gu"
);
const ATTACHED_UNIT_PATTERN = new RegExp(
  `(?<!${UNICODE_WORD_CHARACTER_SOURCE})${SIGNED_GROUPED_QUANTITY_SOURCE}(?:°[A-Za-z]+|[℃℉]|-[A-Za-z]+|[A-Za-z]+)(?:${DECIMAL_NUMBER_SOURCE}(?:°[A-Za-z]+|[℃℉]|-[A-Za-z]+|[A-Za-z]+))*(?!${UNICODE_WORD_CHARACTER_SOURCE})`,
  "giu"
);
const ALPHANUMERIC_IDENTIFIER_PATTERN = new RegExp(
  `(?<!${ASCII_IDENTIFIER_CHARACTER_SOURCE})(?=[A-Za-z0-9_-]*\\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z][A-Za-z0-9_-]*(?!${ASCII_IDENTIFIER_CHARACTER_SOURCE})`,
  "gu"
);
const VERSIONED_IDENTIFIER_PATTERN = new RegExp(
  `(?<!${ASCII_IDENTIFIER_CHARACTER_SOURCE})[A-Za-z][A-Za-z0-9_-]*-\\d+(?:\\.\\d+){1,3}\\b(?!\\.\\d)`,
  "gu"
);

function locate(text, start, end) {
  const before = String(text).slice(0, start);
  const lines = before.split("\n");
  return { start, end, line: lines.length, column: lines.at(-1).length + 1 };
}

function addMatches(candidates, source, pattern, build) {
  for (const match of source.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    candidates.push({ ...build(match), raw: match[0], ...locate(source, start, end) });
  }
}

function isKoreanNominalOccurrence(source, occurrence) {
  if (occurrence.raw !== "실패") return false;
  const lineStart = source.lastIndexOf("\n", occurrence.start - 1) + 1;
  const lineEnd = source.indexOf("\n", occurrence.end);
  const before = source.slice(lineStart, occurrence.start);
  const after = source.slice(occurrence.end, lineEnd === -1 ? source.length : lineEnd);
  // Only the observed deployment/backup/recovery-runner artifact is unambiguous.
  // General noun modifiers (실패 원인, 실패 처리, 통과 기준) may assert an actual
  // outcome, so they retain verdict ownership instead of relying on a suffix.
  return /(?:^|[ \t])배포·백업·$/u.test(before)
    && /^[ \t]+복원[ \t]+실행기(?:와)?(?=$|[ \t,.;:!?()[\]{}])/u.test(after);
}

function classifyVerdictOccurrences(text) {
  const source = String(text);
  const verdicts = [];
  const nominals = [];
  for (const match of source.matchAll(/(?<![A-Za-z0-9_])(?:PASS|FAIL)(?![A-Za-z0-9_])|(?:통과|실패)(?!율)/giu)) {
    // This is a design term, not a test outcome. Do not exempt arbitrary FAIL-* words.
    if (/^fail$/i.test(match[0]) && /^-closed(?![A-Za-z0-9_])/i.test(source.slice(match.index + 4))) continue;
    const occurrence = { raw: match[0], ...locate(source, match.index, match.index + match[0].length) };
    if (/^(?:통과|실패)$/u.test(match[0]) && isKoreanNominalOccurrence(source, occurrence)) {
      nominals.push(occurrence);
    } else {
      verdicts.push(occurrence);
    }
  }
  return { verdicts, nominals };
}

function extractVerdictOccurrences(text) {
  return classifyVerdictOccurrences(text).verdicts;
}

function testSemantic(match, shape) {
  const semantic = shape(match);
  if (match.slice(1).some((value) => value !== undefined && !Number.isSafeInteger(Number(value)))) {
    semantic.unsafeCount = true;
  }
  if (semantic.fail !== undefined) semantic.total = semantic.pass + semantic.fail;
  if (semantic.total !== undefined && semantic.fail === undefined && semantic.total >= semantic.pass) {
    semantic.fail = semantic.total - semantic.pass;
  }
  return semantic;
}

function fullyContained(spans, start, end) {
  return spans.some((span) => span.start <= start && span.end >= end);
}

function partiallyIntersects(spans, start, end) {
  return spans.some((span) => start < span.end && end > span.start)
    && !fullyContained(spans, start, end);
}

function plainReferenceContexts(source, referenceSubjectBefore) {
  const references = new Map();
  const starts = new Set();
  if (!/#\d/.test(source)) return { starts, hashContexts: references };
  const ambiguousMarkup = /[\[\]<>`\\&*_~]|\p{Default_Ignorable_Code_Point}/u;
  const parents = [], headings = [];
  const standalone = !source.trim().includes("\n");
  let lineOffset = 0, paragraphAmbiguous = false, fence = null, unsupportedMarkup = false;
  // Reference starts recorded since the last blank line. A paragraph cannot
  // span a blank line, so these cover every row a setext underline can claim.
  let sinceBlank = [];
  const leaveListContainers = (indent) => {
    while (parents.length && (parents.at(-1).indent >= indent
      || (parents.at(-1).contentIndent !== null && indent < parents.at(-1).contentIndent))) {
      // A marker deeper than the old marker but short of its content belongs
      // to an ancestor list. Legacy section lookup cannot prove that boundary,
      // so refuse subsequent promotion instead of inheriting a stale path.
      if (indent > parents.at(-1).indent) unsupportedMarkup = true;
      parents.pop();
    }
  };
  const recordGroups = (line, offset, owner, context) => {
    // Admit a complete plain-prose group, never just a prefix of a URL/path.
    for (const group of line.matchAll(/#\d+(?:[ \t]*[·/,][ \t]*#\d+)*/g)) {
      if (!/(?:^|[ \t])\(*$/u.test(line.slice(0, group.index))
        && !referenceSubjectBefore(offset + group.index + 1)) continue;
      if (!/^(?:은|는|이|가|을|를|의|과|와|에|에서|부터|까지)?\)*(?:은|는|이|가|을|를|의|과|와|에|에서|부터|까지)?(?:[.,;:!?](?=[ \t]|$))?(?=[ \t]|$)/u
        .test(line.slice(group.index + group[0].length))) continue;
      for (const member of group[0].matchAll(/#\d+/g)) {
        const start = offset + group.index + member.index + 1;
        starts.add(start);
        sinceBlank.push(start);
        if (owner) references.set(start, { owner, context });
      }
    }
  };
  for (const line of source.split("\n")) {
    const offset = lineOffset;
    lineOffset += line.length + 1;
    if (fence) {
      const indent = line.match(/^ */u)[0].length;
      if (line.trim() && indent < fence.containerIndent) fence.outdented = true;
      const close = line.match(/^( *)(`{3,}|~{3,})[ \t]*$/u);
      if (!fence.outdented && close && close[1].length >= fence.containerIndent
        && close[1].length <= fence.containerIndent + 3
        && close[2][0] === fence.marker && close[2].length >= fence.length) fence = null;
      continue;
    }
    // CommonMark also ends a line at CR, which this LF row split keeps inside
    // the row and would hide an underline. Refuse such rows instead of
    // re-deriving line boundaries and offsets.
    // An indented setext underline turns the open paragraph above it into a
    // heading. Row classification here does not follow CommonMark paragraph
    // continuation, so withdraw every reference since the last blank line and
    // hold later promotion. A column-0 underline cannot join a list item.
    if (line.includes("\r") || /^[ \t]+(?:=+|-+)[ \t]*$/u.test(line)) {
      for (const start of sinceBlank) {
        starts.delete(start);
        references.delete(start);
      }
      sinceBlank = [];
      unsupportedMarkup = true;
      continue;
    }
    // Only spaces and tabs make a CommonMark blank line; other Unicode
    // whitespace continues the paragraph above.
    if (/^[ \t]*$/u.test(line)) sinceBlank = [];
    const fenceMatch = line.match(/^( *)(?:([-*+])( {1,4}))?(`{3,}|~{3,})(.*)$/u);
    if (fenceMatch) {
      const indent = fenceMatch[1].length;
      const listMarker = fenceMatch[2];
      leaveListContainers(indent);
      const parent = parents.at(-1);
      const parentIndent = parent ? parent.contentIndent : 0;
      // Only this report subset's known list continuation can own a fence.
      // An unknown layout or unsupported opener cannot pair with a later one.
      if (parentIndent === null || indent < parentIndent || indent > parentIndent + 3
        || (fenceMatch[4][0] === "`" && fenceMatch[5].includes("`"))) {
        unsupportedMarkup = true;
        continue;
      }
      if (parent) parent.hasChildren = true;
      const contentIndent = listMarker ? indent + 1 + fenceMatch[3].length : parentIndent;
      fence = { marker: fenceMatch[4][0], length: fenceMatch[4].length,
        containerIndent: contentIndent, outdented: false };
      if (listMarker) parents.push({ indent, contentIndent, text: fenceMatch[4] + fenceMatch[5],
        ambiguous: true, hasChildren: true });
      continue;
    }
    const heading = line.match(/^([ \t]*)(#{1,6})[ \t]+(.+)$/u);
    if (heading) {
      // Only the closed report-header presentation is trusted HTML metadata.
      const title = heading[3].replace(/^<span style="color:blue">([^<>&]+)<\/span>$/u, "$1");
      const indent = heading[1].replace(/\t/g, "    ").length;
      leaveListContainers(indent);
      unsupportedMarkup ||= ambiguousMarkup.test(title);
      if (parents.length) {
        parents.at(-1).hasChildren = true;
        paragraphAmbiguous = true;
        continue;
      }
      while (headings.length && headings.at(-1).level >= heading[2].length) headings.pop();
      headings.push({ level: heading[2].length, text: title,
        ambiguous: unsupportedMarkup });
      parents.length = 0;
      paragraphAmbiguous = false;
      continue;
    }
    const bullet = line.match(/^([ \t]*)[-*+]([ \t]+)(.+)$/u);
    if (!bullet) {
      unsupportedMarkup ||= ambiguousMarkup.test(line);
      if (line.trim()) {
        paragraphAmbiguous = true;
        if (parents.length) parents.at(-1).hasChildren = true;
        if (standalone && !/^[ \t]/u.test(line) && !unsupportedMarkup
          && !parents.some(parent => parent.ambiguous) && !headings.some(parent => parent.ambiguous)) {
          recordGroups(line, offset);
        }
      }
      continue;
    }
    const indent = bullet[1].replace(/\t/g, "    ").length;
    leaveListContainers(indent);
    const layoutAmbiguous = /\t/u.test(bullet[1] + bullet[2]) || !bullet[3].trim();
    const codeIndented = (!parents.length ? indent >= 4
      : parents.at(-1).contentIndent === null || indent >= parents.at(-1).contentIndent + 4)
      || bullet[2].length > 4;
    if (parents.length) parents.at(-1).hasChildren = true;
    const body = bullet[3].replace(/^\[Notion\](?:[ \t]+|$)/u, "");
    // Refuse the whole unsupported scope instead of guessing where a link,
    // definition title, HTML body, or inline code ends. No later line resets it.
    // ATX openers can follow same-line list markers. A preceding [Notion]
    // label keeps the hashes in paragraph text until that label is removed.
    const atxHeading = /^(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*#{1,6}(?:[ \t]|$)/u.test(bullet[3]);
    unsupportedMarkup ||= ambiguousMarkup.test(body) || atxHeading;
    const ambiguous = layoutAmbiguous || codeIndented || paragraphAmbiguous || unsupportedMarkup;
    const inherited = parents.some(parent => parent.ambiguous)
      || headings.some(parent => parent.ambiguous);
    const context = [...headings.map(parent => parent.text), ...parents.map(parent => parent.text), bullet[3]];
    const owner = { indent, contentIndent: layoutAmbiguous || codeIndented ? null : indent + 1 + bullet[2].length,
      ambiguous, text: bullet[3], hasChildren: false };
    parents.push(owner);
    if (ambiguous || inherited) continue;
    // Ambiguous markup retains the original quantity grammar instead.
    recordGroups(line, offset, owner, context);
  }
  // Only leaf clauses are self-contained. Added children/continuations cannot
  // relabel a reference after its own row has already been scanned.
  return { starts, hashContexts: new Map([...references].filter(([, entry]) => !entry.owner.hasChildren)
    .map(([start, entry]) => [start, entry.context])) };
}

function collectCandidates(source, systemFacts, options) {
  const candidates = [];
  // Explicit software version labels, not arbitrary words followed by a decimal
  // (which could be a measured quantity). Bind the product and full release
  // token, including letter, prerelease and build suffixes, to one fact.
  for (const match of source.matchAll(NAMED_VERSION_PATTERN)) {
    const start = match.index + match[0].length - match[2].length;
    candidates.push({
      prefix: "V", type: "named_version", kind: "named_version",
      raw: match[2], subject: match[1], semantic: { version: match[2].replace(/^v/, "") },
      ...locate(source, start, start + match[2].length),
    });
  }
  const addTest = (pattern, shape) => addMatches(candidates, source, pattern, (match) => ({
    prefix: "T",
    type: "test_result",
    kind: "test_result",
    semantic: testSemantic(match, shape),
  }));

  // Schema-v2 fact separators are horizontal: \s would join separate source lines.
  addTest(/PASS[ \t]*(\d+)[ \t]*\/[ \t]*(\d+)/gi, (match) => ({
    pass: Number(match[1]), fail: Number(match[2]),
  }));
  addTest(/(\d+)[ \t]*\/[ \t]*(\d+)[ \t]*PASS/gi, (match) => ({
    pass: Number(match[1]), total: Number(match[2]),
  }));
  addTest(/(\d+)[ \t]*건?[ \t]*PASS[^\r\n\d]{0,24}(?:실패|FAIL)[ \t]*(\d+)[ \t]*건?/gi, (match) => ({
    pass: Number(match[1]), fail: Number(match[2]),
  }));
  addTest(/(\d+)[ \t]*건?[ \t]*PASS/gi, (match) => ({ pass: Number(match[1]) }));

  const classifiedVerdicts = classifyVerdictOccurrences(source);
  for (const occurrence of classifiedVerdicts.verdicts) {
    candidates.push({
      ...occurrence, prefix: "T", type: "test_verdict", kind: "test_verdict",
      semantic: { verdict: occurrence.raw },
    });
  }
  for (const occurrence of classifiedVerdicts.nominals) {
    candidates.push({
      ...occurrence, prefix: "V", type: "protected_token", kind: "protected_token",
      semantic: { normalized: occurrence.raw },
    });
  }

  // `PR #53·#54`, `이슈 #51`의 숫자는 수량이 아니라 참조 식별자다. 특히 목록의
  // 두 번째 이후 번호는 뒤따르는 한국어(`54 머지`) 때문에 counted_quantity로
  // 오분류되기 쉬우므로 더 높은 우선순위의 닫힌 문법으로 먼저 묶는다.
  const referenceSubjectBefore = (start) => {
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    const prefix = source.slice(lineStart, start);
    const match = prefix.match(
      /(?:^|[ \t])\(*(PR|이슈|issue)[ \t]*#(?:\d+[ \t]*(?:[·/,])[ \t]*#?)*$/iu
    );
    if (!match) return null;
    return match[1].toLowerCase() === "pr" ? "pull_request" : "issue";
  };
  const plainReferences = plainReferenceContexts(source, referenceSubjectBefore);
  // Old sealed Q facts skip unlabelled promotion; all reference kinds share
  // the complete-token and plain-markup boundary.
  const unlabelledReferenceContexts = options.legacyHashReferences
    ? new Map() : plainReferences.hashContexts;
  for (const match of source.matchAll(/#(\d+)/g)) {
    const start = match.index + 1;
    const subject = (plainReferences.starts.has(start) && referenceSubjectBefore(start))
      || (unlabelledReferenceContexts.has(start) ? "hash_reference" : null);
    if (!subject) continue;
    const end = start + match[1].length;
    candidates.push({
      prefix: "Q",
      type: "reference_number",
      kind: "reference_number",
      raw: match[1],
      subject,
      semantic: { referenceKind: subject, referenceNumber: Number(match[1]),
        ...(subject === "hash_reference" ? { referenceContext: unlabelledReferenceContexts.get(start) } : {}) },
      ...locate(source, start, end),
    });
  }

  const countedPattern = new RegExp(
    String.raw`(?<![A-Za-z0-9_])(${SIGNED_GROUPED_QUANTITY_SOURCE})[ \t]*(개|건|회|가지|번|차례)(?=[ \t의])[ \t]*(?:의[ \t]*)?([가-힣]+)`,
    "g"
  );
  for (const match of source.matchAll(countedPattern)) {
    const start = match.index;
    const counterEnd = source.indexOf(match[2], start + match[1].length) + match[2].length;
    candidates.push({
      prefix: "Q",
      type: "counted_quantity",
      kind: "counted_quantity",
      raw: source.slice(start, counterEnd),
      subject: match[3],
      semantic: { quantity: Number(match[1].replace(/,/g, "")) },
      ...locate(source, start, counterEnd),
    });
  }

  const bareCountedPattern = new RegExp(
    String.raw`(?<![A-Za-z0-9_])(${SIGNED_GROUPED_QUANTITY_SOURCE})[ \t]+([가-힣]+)(?=\s|$|[.,:;!?()[\]{}'"\x60])`,
    "g"
  );
  for (const match of source.matchAll(bareCountedPattern)) {
    const start = match.index;
    const end = start + match[1].length;
    candidates.push({
      prefix: "Q",
      type: "counted_quantity",
      kind: "counted_quantity",
      raw: match[1],
      subject: match[2],
      semantic: { quantity: Number(match[1].replace(/,/g, "")) },
      ...locate(source, start, end),
    });
  }

  // `30 business days`, `4 logical cores`처럼 숫자와 분리된 영어 수량 head는
  // marker 표면에는 넣지 않되 명시적으로 지원하는 마지막 head와 결합한다.
  const spacedEnglishTargetPattern = /(?<![A-Za-z0-9_])([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[ \t]+([A-Za-z]+(?:-[A-Za-z]+)*(?:[ \t]+[A-Za-z]+(?:-[A-Za-z]+)*)*)(?![A-Za-z-])/g;
  for (const match of source.matchAll(spacedEnglishTargetPattern)) {
    const start = match.index;
    if (!hasEnglishQuantityContext(source, start)) continue;
    const target = extractEnglishQuantityTarget(match[2]);
    if (!target) continue;
    const end = start + match[1].length;
    candidates.push({
      prefix: "Q",
      type: "counted_quantity",
      kind: "counted_quantity",
      raw: match[1],
      target,
      semantic: { quantity: Number(match[1]) },
      ...locate(source, start, end),
    });
  }

  // `2채널`처럼 숫자에 바로 붙은 한글 대상도 숫자 fact의 일부로 묶는다.
  // marker surface는 기존 계약대로 숫자만 유지하되, 앞 문맥(subject)과 붙임 대상(target)을
  // 각각 검증해 `gstApp 2채널` → `WLAN 2포트` 양쪽 변조를 모두 차단한다.
  const attachedKoreanTargetPattern = new RegExp(
    String.raw`(?<![A-Za-z0-9_])(${SIGNED_GROUPED_QUANTITY_SOURCE})([가-힣]+)`,
    "g"
  );
  for (const match of source.matchAll(attachedKoreanTargetPattern)) {
    const start = match.index;
    const end = start + match[1].length;
    candidates.push({
      prefix: "Q",
      type: "counted_quantity",
      kind: "counted_quantity",
      raw: match[1],
      target: match[2],
      semantic: { quantity: Number(match[1].replace(/,/g, "")) },
      ...locate(source, start, end),
    });
  }

  const addProtected = (pattern, prefix, type, kind) => addMatches(
    candidates,
    source,
    pattern,
    (match) => ({
      prefix,
      type,
      kind,
      semantic: {
        normalized: match[0].replace(/[\t\p{Zs}]+/gu, "").toLowerCase(),
      },
    })
  );

  addProtected(/(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?[ \t]*%/g, "Q", "measured_quantity", "percentage");
  addProtected(/(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?[ \t]*[x×][ \t]*[+-]?\d+(?:\.\d+)?\b/gi, "Q", "measured_quantity", "dimension");
  addProtected(
    SCIENTIFIC_WITH_UNIT_PATTERN,
    "Q",
    "measured_quantity",
    "scientific_notation"
  );
  addProtected(
    /(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?[eE][+-]?\d+(?![A-Za-z0-9_])/g,
    "Q",
    "measured_quantity",
    "scientific_notation"
  );
  addProtected(
    SHARED_UNIT_SLASH_PATTERN,
    "Q",
    "measured_quantity",
    "shared_unit_slash"
  );
  addProtected(
    SUPPORTED_UNIT_PATTERN,
    "Q",
    "measured_quantity",
    "supported_unit"
  );
  addProtected(
    CONNECTED_POSITIVE_UNIT_PATTERN,
    "Q",
    "measured_quantity",
    "supported_unit"
  );
  addProtected(
    ATTACHED_UNIT_PATTERN,
    "Q",
    "measured_quantity",
    "attached_unit"
  );
  addProtected(/\b\d{4}-\d{2}-\d{2}\b/g, "V", "protected_token", "iso_date");
  addProtected(/(?<![A-Za-z0-9_])[+-]?0x[0-9a-f]+\b/gi, "V", "protected_token", "hexadecimal");
  addProtected(/(?<![A-Za-z0-9_])v\d+\b/gi, "V", "protected_token", "version");
  addProtected(VERSION_RANGE_PATTERN, "V", "protected_token", "version");
  addProtected(/(?<![A-Za-z0-9_])(?:v|[+-])?\d+(?:\.\d+){1,3}\b/gi, "V", "protected_token", "version");
  addProtected(VERSIONED_IDENTIFIER_PATTERN, "V", "protected_token", "alphanumeric_identifier");
  addProtected(ALPHANUMERIC_IDENTIFIER_PATTERN, "V", "protected_token", "alphanumeric_identifier");
  // A ratio cannot start inside a dotted address/version (192.168.0.0/24).
  addProtected(/(?<![A-Za-z0-9_])(?<!\d\.)[+-]?\d+(?:\.\d+)?[ \t]*\/[ \t]*[+-]?\d+(?:\.\d+)?\b/g, "V", "protected_token", "ratio");
  addProtected(/(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?\b/g, "Q", "quantity", "bare_number");

  for (const fact of systemFacts) {
    if (!fact || !fact.raw) continue;
    let start = source.indexOf(fact.raw);
    while (start !== -1) {
      const end = start + fact.raw.length;
      candidates.push({
        prefix: "S",
        type: fact.type || "system",
        kind: "system",
        raw: fact.raw,
        semantic: fact.semantic || null,
        subject: fact.subject || null,
        allowedNormalizations: Array.isArray(fact.allowedNormalizations)
          ? [...fact.allowedNormalizations]
          : [],
        ...locate(source, start, end),
      });
      start = source.indexOf(fact.raw, end);
    }
  }

  return candidates;
}

function collectMarkerSuffixCandidates(source, markedSpans, sourceCandidates) {
  // A complete device ID followed by a spaced unit name (MAX9296 fps) is not
  // a measurement of its numeric suffix. Numeric/version/hex markers still
  // require the existing suffix checks, and attached identifier edits still fail.
  const markedIdentifiers = sourceCandidates.filter(candidate =>
    candidate.kind === 'alphanumeric_identifier'
    && /^[A-Za-z][A-Za-z0-9_-]*\d$/.test(candidate.raw)
    && !/^v\d/i.test(candidate.raw)
    && fullyContained(markedSpans,candidate.start,candidate.end)
  );
  const candidates = [];
  const addProtected = (pattern, kind) => addMatches(candidates, source, pattern, (match) => ({
    prefix: "Q",
    type: "measured_quantity",
    kind,
    semantic: {
      normalized: match[0].replace(/[\t\p{Zs}]+/gu, "").toLowerCase(),
    },
  }));

  addProtected(/[+-]?\d+(?:\.\d+)?[ \t]*%/g, "percentage");
  addProtected(
    MARKER_SUFFIX_UNIT_PATTERN,
    "supported_unit"
  );
  return candidates.filter((candidate) =>
    partiallyIntersects(markedSpans, candidate.start, candidate.end)
    && !markedIdentifiers.some(identifier =>
      identifier.start < candidate.start && candidate.start < identifier.end
      && /^[\t\p{Zs}]+/u.test(source.slice(identifier.end,candidate.end))
    )
  );
}

const ESCAPE_BODY = /^(?:[0-7]{1,3}|x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{4})$/;

function isEscapeBody(source, candidate) {
  if (!ESCAPE_BODY.test(candidate.raw)) return false;
  let backslashes = 0;
  for (let index = candidate.start - 1; index >= 0 && source[index] === "\\"; index -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

function wordDiffRegexRanges(source) {
  const ranges = [];
  const quotedOption = /(?:^|[ \t\r\n`])--word-diff-regex(?:=|[ \t]+)(['"])([^'"\\`\r\n]*)\1(?=$|[ \t\r\n`])/dg;
  const characterClass = /\[\^?(?:[0-9]-[0-9]|[A-Za-z]-[A-Za-z])+\]/g;
  for (const option of source.matchAll(quotedOption)) {
    const [operandStart] = option.indices[2];
    for (const range of option[2].matchAll(characterClass)) {
      const start = operandStart + range.index;
      ranges.push({ start, end: start + range[0].length });
    }
  }
  return ranges;
}

function extractSchemaV2FactOccurrences(text, options = {}) {
  const source = String(text);
  const systemFacts = Array.isArray(options.systemFacts) ? options.systemFacts : [];
  const markedSpans = Array.isArray(options.markedSpans) ? options.markedSpans : [];
  const regexRanges = options.legacyRegexRanges ? [] : wordDiffRegexRanges(source);
  const sourceCandidates = collectCandidates(source, systemFacts, options);
  const candidates = [
    ...sourceCandidates,
    ...collectMarkerSuffixCandidates(source, markedSpans, sourceCandidates),
  ]
    // Existing sealed catalogs may own GLIBC/wpa_supplicant versions as Q
    // quantities. Claim validation must be able to use that original grammar.
    .filter((candidate) => !(options.legacyCountedVersions && candidate.kind === "named_version"))
    .filter((candidate) => !fullyContained(markedSpans, candidate.start, candidate.end))
    .filter((candidate) => !fullyContained(regexRanges, candidate.start, candidate.end))
    // An escape body after an odd backslash run (`tr '\000'`, `\033`, `\x1F`, `é`) is code,
    // not a report fact, and a marker there would parse as an escaped bracket (`\[[fact:…]]`).
    // Prose values such as `\99건` stay protected.
    .filter((candidate) => !isEscapeBody(source, candidate))
    // A count cannot start inside a marked fact (`[[fact:V0001|1.7.1]] PASS` is not `1 PASS`);
    // the source catalog drops it the same way because the earlier fact occupies its start.
    .filter((candidate) => candidate.kind !== "test_result"
      || !markedSpans.some((span) => span.start < candidate.start && candidate.start < span.end))
    // A source-owned slash list may span the whole `40/80 MHz` value. In an
    // annotated output, however, a list beginning inside an existing marker
    // cannot absorb a newly appended unit; leave that crossing to the existing
    // marker-suffix measurement check.
    .filter((candidate) => candidate.kind !== "shared_unit_slash"
      || !markedSpans.some((span) => span.start <= candidate.start && candidate.start < span.end))
    .sort((left, right) =>
      left.start - right.start
      || right.end - left.end
      || CANDIDATE_PRIORITY[left.kind] - CANDIDATE_PRIORITY[right.kind]
      || left.raw.localeCompare(right.raw)
    );

  const selected = [];
  let occupiedUntil = -1;
  for (const candidate of candidates) {
    if (candidate.start < occupiedUntil) continue;
    selected.push(candidate);
    occupiedUntil = candidate.end;
  }
  return selected;
}

module.exports = { extractSchemaV2FactOccurrences, extractVerdictOccurrences };
