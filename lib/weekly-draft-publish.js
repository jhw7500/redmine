// 초안 게시 — 기존 update 경로를 감싸고, 게시한 본문을 final.md로 보관한다.
// 기본은 작성자 승인 게시다. unreviewed는 비어 있는 섹션에만 승인을 묻지 않고 `승인: 없음`으로 올린다.
const fs = require("node:fs");
const { update: defaultUpdate } = require("./publisher");
const { prepareDraftFormat } = require("./weekly-draft-publish-format");
const { prepareNumericEvidence } = require("./weekly-draft-publish-evidence");
const { prepareDraftStatus, UNDERLINE_NOTICE } = require("./weekly-draft-publish-status");
const { stripAstralChars } = require("./text-normalization");
const { splitLinks, joinLinks, withoutLinks } = require("./weekly-draft-link-lines");
const { bodyLines } = require("./weekly-draft-numbers");
const { sha256, writeTextAtomic } = require("./report-artifact");
const store = require("./weekly-draft-store");
const { blockingWarnings, isPublishable } = require("./report-publishability");
const factValidator = require("./fact-validator");
const { createPresentationNoteFlow: defaultNoteFlow } = require("./presentation-note-flow");

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function readOptionalText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

// 게시는 봉인된(sealed) 주 스냅샷이 있어야 한다. 해시(F12)와 발표노트 후보(F13)가 여기서 나온다.
function readSealedSnapshot(outputDir, meetingDate) {
  const file = store.weekFile(outputDir, meetingDate, "snapshot");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw codedError("WEEKLY_SNAPSHOT_MISSING", `게시하려면 주 폴더의 수집 스냅샷이 필요하다. 먼저 start로 수집한다: ${file}`);
  }
  let snapshot;
  try {
    snapshot = JSON.parse(raw);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new Error("not an object");
  } catch (cause) {
    const error = codedError("WEEKLY_SNAPSHOT_INVALID", `snapshot.json을 읽을 수 없다: ${file}`);
    error.cause = cause;
    throw error;
  }
  if (snapshot.status !== "sealed") {
    throw codedError("WEEKLY_SNAPSHOT_NOT_SEALED", `수집이 끝까지 되지 않은 스냅샷으로는 게시하지 않는다(status: ${snapshot.status}). start --refresh로 다시 수집한다: ${file}`);
  }
  return snapshot;
}

// 묻지 않는 게시에서는 결과를 막아 줄 사람이 없다. 무인 게시(run-report-env.sh publish)처럼 검증 우회를 쓰지 않고,
// 발표노트는 작성자가 태그를 붙인 것만 등록한다.
function unreviewedEnv(env) {
  return {
    ...env,
    validationMode: "block",
    validationOverride: false,
    presentationNoteMode: env.presentationNoteMode === "off" ? "off" : "tagged",
  };
}

// 이 게시에 쓴 자료의 구간. 다음 수집이 이 끝에서 이어지므로 실제로 게시한 스냅샷에서만 얻는다.
function reviewedRangeOf(snapshot) {
  const { startInclusive: start, endExclusive: end } = snapshot.range || {};
  return start && end ? { start, end } : undefined;
}

// 위키와 화면에는 `12/23 06:00 ~ 12/29 15:20`처럼 적는다.
function reviewedText({ start, end }) {
  return [start, end].map((iso) => store.kstMinute(iso).slice(5).replace("-", "/")).join(" ~ ");
}

async function publishApproved(givenConfig, meetingDate, options = {}) {
  const provider = options.provider === "codex" ? "codex" : "claude";
  const update = options.update || defaultUpdate;
  const unreviewed = options.unreviewed === true;
  const config = unreviewed ? { ...givenConfig, env: unreviewedEnv(givenConfig.env) } : givenConfig;
  const now = options.now || (() => new Date());
  if (config.env.autoApprove) {
    throw codedError("WEEKLY_PUBLISH_AUTO_APPROVE", "AUTO_APPROVE가 켜져 있어 게시하지 않는다. 작성자 승인은 자동 승인으로 대신할 수 없다.");
  }
  const outputDir = config.env.outputDir;
  const draftPath = store.weekFile(outputDir, meetingDate, "draft");
  const originalDraft = stripAstralChars(readOptionalText(draftPath));   // 위키가 저장하지 못하는 글자(이모지 등)를 빼고 점검한다
  const header = config.env.sectionHeader;
  let formatted = prepareDraftFormat(header, originalDraft, draftPath);
  if (bodyLines(formatted).length === 0) {
    throw codedError("WEEKLY_DRAFT_MISSING", `게시할 초안이 없거나 본문이 비어 있다: ${draftPath}`);
  }
  const snapshot = readSealedSnapshot(outputDir, meetingDate);
  store.readRecord(outputDir, meetingDate);   // 깨진 record.json은 위키에 쓰기 전에 여기서 막는다
  // 기존 게시(runUpdate)와 같은 open-status 관문. index.js는 lib를 다시 불러오므로 호출 때 읽는다.
  const { resolveOpenIssueVerifierOptions } = require("../index");
  const validate = (content) => factValidator.validateNonFactRules(withoutLinks(content), {
    meetingDate,
    reportDepth: Number(config.env.reportDepth),
    snapshotHash: snapshot.contentHash,
    sectionHeader: header,
    repos: config.repos,
    openIssueVerifierOptions: resolveOpenIssueVerifierOptions(config),
  });
  const evidence = readOptionalText(store.weekFile(outputDir, meetingDate, "evidence"));
  const { text: reportDraft, links } = splitLinks(originalDraft);
  const numeric = prepareNumericEvidence(reportDraft, evidence, snapshot);
  // 수치 점검은 줄 수를 바꾸지 않으므로 여기서 문서 링크를 제자리에 되돌린다.
  if (numeric.draftContent !== reportDraft) formatted = prepareDraftFormat(header, joinLinks(numeric.draftContent, links), draftPath);
  const { draftContent, reviewLines } = prepareDraftStatus(formatted, validate);
  // 링크할 문서는 작성자가 고른다. 고르면 승인 게시로 올리므로, 묻지 않는 게시에 링크가 있으면 고르지 않은 것이다.
  // 링크 문법은 여러 가지라 모양을 하나씩 찾지 않고, 링크를 만드는 데 드는 글자가 있으면 막는다. 첫 줄은 머리줄이다.
  // 정리하면서 글자가 빠지면 앞뒤가 붙어 주소가 될 수 있으므로 정리를 마친 글을 본다.
  const addressed = unreviewed ? draftContent.split("\n").slice(1).filter((line) => /\[|\/\/|www\.|@|&(?:#|[a-z][a-z0-9]+;)|<(?!\/?u>)[a-z/!?]/i.test(line)) : [];
  if (addressed.length) {
    throw codedError("WEEKLY_PUBLISH_ADDRESS", `승인 없이 올리는 글에는 링크나 주소가 되는 글자([, //, www., @, &#64; 같은 HTML 문자 참조, <u> 말고 다른 HTML 태그)를 넣지 않는다. 고칠 줄(게시할 때 정리한 글이라 draft.md와 조금 다를 수 있다): ${addressed.map((line) => line.trim()).join(" / ")}`);
  }
  // 승인 전에는 본문에서 뺀 상태 문장을 위키에 옮기지 않는다. 작성자에게 알릴 수 있게 화면에만 적는다.
  const omitted = unreviewed ? reviewLines.filter((line) => line !== UNDERLINE_NOTICE) : [];
  if (unreviewed) {
    for (const line of reviewLines) console.log(`${line === UNDERLINE_NOTICE ? "자동으로 고친 표기" : "위키에 싣지 않은 문장"}: ${line}`);
  }
  const findings = [...new Set([...(unreviewed ? [] : reviewLines), ...numeric.reviewLines])];
  const reviewBlock = findings.length ? ["**검토 필요(자동)**", ...findings.map(line => `- ${line}`)].join("\n") : "";
  const assertReady = (publishContent = draftContent) => {
    const { issues } = validate(publishContent);
    // index.js assertPublishable과 같은 판정. 단 validationMode가 없으면 막는다(명시적 "warn"만 계속).
    const hasError = issues.some((issue) => issue.severity === "error");
    const status = hasError ? "FAIL" : issues.some((issue) => issue.severity === "warning") ? "WARNING" : "PASS";
    const validation = { status, issues };
    if (isPublishable(validation)) {
      if (status === "WARNING") {
        const codes = issues.filter((issue) => issue.severity === "warning").map((issue) => issue.code).join(", ");
        console.warn(`[validation] WARNING${codes ? `(${codes})` : ""} — 게시를 막는 항목은 없습니다. 경고는 수동 확인이 필요합니다.`);
      }
      return;
    }
    if (config.env.validationOverride === true) {
      console.warn(`[validation] VALIDATION_OVERRIDE=1 — ${status} 결과를 수동 우회합니다.`);
      return;
    }
    if (config.env.validationMode === "warn") {
      console.warn(`[validation] VALIDATION_MODE=warn — ${status} 상태로 계속합니다.`);
      return;
    }
    const blocking = issues.filter((issue) => issue.severity === "error" || blockingWarnings(validation).includes(issue));
    const lines = blocking.map((issue) => {
      const where = issue.line || issue.text;
      return `${issue.code}${where ? ` [${where}]` : ""}${issue.message ? ` ${issue.message}` : ""}`;
    });
    throw codedError("WEEKLY_PUBLISH_NOT_READY", `게시할 수 없는 문제가 있다: ${lines.join(" / ")}`);
  };
  assertReady();
  const notes = (options.createPresentationNoteFlow || defaultNoteFlow)({ config, snapshot, reportContent: draftContent, assertReady });
  if (unreviewed) notes.showNotePreview();   // 묻지 않는 경로에서는 update가 등록 대상을 출력하지 않는다
  const reviewedRange = reviewedRangeOf(snapshot);
  if (reviewedRange) console.log(`검토 범위: ${reviewedText(reviewedRange)}`);   // 서명 줄은 미리보기에 나오지 않는다
  // 세션은 미리보기와 게시를 따로 실행한다. 작성자가 본 미리보기의 번호를 게시할 때 받아, 그 사이 바뀐 것을 올리지 않는다.
  let previewId;
  const onPreview = ({ currentSection, preview }) => {
    previewId = sha256(JSON.stringify([currentSection, preview, reviewedRange, notes.noteTargets])).slice(0, 12);
    console.log(`미리보기 번호: ${previewId}`);
  };
  const interactive = options.interactive ?? process.stdin.isTTY === true;   // 터미널에서는 같은 실행의 미리보기를 보고 답한다
  const onApproved = () => {
    if (options.preview === undefined ? interactive : options.preview === previewId) return;
    throw codedError("WEEKLY_PREVIEW_STALE", options.preview === undefined
      ? "작성자가 본 미리보기의 번호가 없다. 미리보기를 보여 주고 게시 지시를 받은 뒤 --preview <번호>를 붙인다."
      : `미리보기 ${options.preview} 뒤에 위키의 내 섹션, 초안, 근거표, 검토 범위, 발표노트 등록 대상 가운데 하나가 바뀌었다. 미리보기를 다시 보여 주고 게시 지시를 다시 받는다.`);
  };
  let result;
  try {
    result = await update(
      { ...config, env: { ...config.env, wikiUrl: "", outputPath: draftPath, autoApprove: unreviewed } },
      store.toMeetingDateObject(meetingDate),
      { draftContent, reviewBlock, generationProvider: provider, assertReady, loadNoteRefs: notes.loadNoteRefs, showNotePreview: notes.showNotePreview,
        ...(reviewedRange ? { reviewedRange: reviewedText(reviewedRange) } : {}),
        ...(unreviewed ? { emptySectionOnly: true, wikiComment: "초안 게시 (승인 전)" } : { onPreview, onApproved }) },
    );
  } catch (error) {
    if (error.code === "PUBLISH_SECTION_CHANGED") throw error;   // 위키에는 쓰지 않았고, 할 일은 메시지에 있다
    const marked = notes.markWriteEvidence(error) || error;
    if (marked.serverState === "written_unverified" || marked.wikiWriteAttempted === true) {
      const wrapped = codedError("WEEKLY_PUBLISH_UNVERIFIED", `위키에 써졌을 수 있다. 위키 페이지와 발표노트 이슈를 직접 확인한다. 원래 오류: ${marked.code} ${marked.message}`);
      wrapped.cause = marked;
      throw wrapped;
    }
    throw marked;
  }
  if (!result) return { status: "not_published", ...(unreviewed ? { omitted } : {}) };
  const finalPath = store.weekFile(outputDir, meetingDate, "final");
  const finalText = `${result.finalSection}\n`;
  let artifact = "final.md";
  try {
    writeTextAtomic(finalPath, finalText);
    artifact = "record.json";
    store.updateRecord(outputDir, meetingDate, {
      status: "published",
      approved: !unreviewed,
      publishedAt: now().toISOString(),
      wikiVersion: result.remote.version,
      provider,
      finalLines: bodyLines(finalText).length,
      reviewedRange,
    }, { now });
    artifact = "INDEX.md";
    store.writeIndex(outputDir);
  } catch (cause) {
    const error = codedError("WEEKLY_PUBLISH_ARCHIVE_FAILED",
      `${meetingDate} 위키 버전 ${result.remote.version} 확인 후 로컬 ${artifact} 저장에 실패했다. 재게시하지 말고 로컬 기록을 확인한다. 원래 오류: ${cause.message}`);
    error.cause = cause;
    throw error;
  }
  if (!unreviewed) await notes.closeCompleted();   // 작업 종료는 되돌리기 어려우므로 승인 게시에서만 한다
  return { status: "published", changed: Boolean(result.changed), wikiVersion: result.remote.version, finalPath };
}

module.exports = { publishApproved };
