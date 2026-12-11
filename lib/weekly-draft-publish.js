// 작성자 승인 게시 — 기존 update 승인 경로를 감싸고, 게시한 본문을 final.md로 보관한다.
const fs = require("node:fs");
const { update: defaultUpdate } = require("./publisher");
const { bodyLines } = require("./weekly-draft-numbers");
const { writeTextAtomic } = require("./report-artifact");
const store = require("./weekly-draft-store");
const { blockingWarnings, isPublishable } = require("./report-publishability");
const factValidator = require("./fact-validator");
const { createPresentationNoteFlow: defaultNoteFlow } = require("./presentation-note-flow");

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// 게시 전 초안 구조 검사. update()는 작성자가 y를 넣은 뒤에야 머리줄을 세고 맨 끝 서명만 떼므로,
// 여기서 먼저 막아 승인 질문에 가기 전에 실제 원인을 알린다.
function assertDraftStructure(header, draft, draftPath) {
  if (typeof header !== "string" || !header.trim()) {
    throw codedError("WEEKLY_DRAFT_HEADER", "게시할 머리줄을 확인할 수 없다. sectionHeader 설정을 확인한다.");
  }
  const firstLine = draft.split("\n").find((line) => line.trim() !== "");
  if (firstLine === undefined || firstLine.trim() !== header) {
    throw codedError("WEEKLY_DRAFT_HEADER", `초안의 첫 줄이 머리줄이 아니다: ${draftPath}`);
  }
  const headerCount = draft.split(header).length - 1;
  if (headerCount !== 1) {
    throw codedError("WEEKLY_DRAFT_HEADER", `초안에 머리줄이 ${headerCount}개 있다(1개 기대): ${draftPath}`);
  }
  if (header.includes("color:blue")) {
    const blueCount = (draft.match(/#### <span style="color:blue">/g) || []).length;
    if (blueCount !== 1) {
      throw codedError("WEEKLY_DRAFT_HEADER", `초안에 파란 머리줄이 ${blueCount}개 있다(1개 기대): ${draftPath}`);
    }
  }
  // 게시 전 검사에서는 들여쓴 서명과 자동 검토 표시도 잡는다.
  const marked = [];
  draft.split("\n").forEach((line, index) => {
    const t = line.trimStart();
    if (t.startsWith("*작성:") || t.startsWith("**검토 필요(자동)**")) marked.push(index + 1);
  });
  if (marked.length > 0) {
    throw codedError("WEEKLY_DRAFT_SIGNATURE", `초안에 서명(*작성:) 또는 검토 필요 표시 줄이 있다(${marked.join(", ")}번째 줄). 서명은 게시할 때 붙으므로 지우고 다시 실행한다: ${draftPath}`);
  }
  if (draft.trimEnd().split("\n").pop().trim() === "---") {
    throw codedError("WEEKLY_DRAFT_SEPARATOR", `초안의 끝 구분선(---)은 게시할 때 붙는다. 지우고 다시 실행한다: ${draftPath}`);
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

async function publishApproved(config, meetingDate, options = {}) {
  const provider = options.provider === "codex" ? "codex" : "claude";
  const update = options.update || defaultUpdate;
  const now = options.now || (() => new Date());
  if (config.env.autoApprove) {
    throw codedError("WEEKLY_PUBLISH_AUTO_APPROVE", "AUTO_APPROVE가 켜져 있어 게시하지 않는다. 작성자 승인은 자동 승인으로 대신할 수 없다.");
  }
  const outputDir = config.env.outputDir;
  const draftPath = store.weekFile(outputDir, meetingDate, "draft");
  let draftContent = "";
  try {
    draftContent = fs.readFileSync(draftPath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (bodyLines(draftContent).length === 0) {
    throw codedError("WEEKLY_DRAFT_MISSING", `게시할 초안이 없거나 본문이 비어 있다: ${draftPath}`);
  }
  assertDraftStructure(config.env.sectionHeader, draftContent, draftPath);
  const snapshot = readSealedSnapshot(outputDir, meetingDate);
  store.readRecord(outputDir, meetingDate);   // 깨진 record.json은 위키에 쓰기 전에 여기서 막는다
  // 기존 게시(runUpdate)와 같은 open-status 관문. index.js는 lib를 다시 불러오므로 호출 때 읽는다.
  const { resolveOpenIssueVerifierOptions } = require("../index");
  const assertReady = (publishContent = draftContent) => {
    const { issues } = factValidator.validateNonFactRules(publishContent, {
      meetingDate,
      reportDepth: Number(config.env.reportDepth),
      snapshotHash: snapshot.contentHash,
      sectionHeader: config.env.sectionHeader,
      repos: config.repos,
      openIssueVerifierOptions: resolveOpenIssueVerifierOptions(config),
    });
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
  let result;
  try {
    result = await update(
      { ...config, env: { ...config.env, wikiUrl: "", outputPath: draftPath } },
      store.toMeetingDateObject(meetingDate),
      { draftContent, generationProvider: provider, assertReady, loadNoteRefs: notes.loadNoteRefs, showNotePreview: notes.showNotePreview },
    );
  } catch (error) {
    const marked = notes.markWriteEvidence(error) || error;
    if (marked.serverState === "written_unverified" || marked.wikiWriteAttempted === true) {
      const wrapped = codedError("WEEKLY_PUBLISH_UNVERIFIED", `위키에 써졌을 수 있다. 위키 페이지와 발표노트 이슈를 직접 확인한다. 원래 오류: ${marked.code} ${marked.message}`);
      wrapped.cause = marked;
      throw wrapped;
    }
    throw marked;
  }
  if (!result) return { status: "not_published" };
  const finalPath = store.weekFile(outputDir, meetingDate, "final");
  const finalText = `${result.finalSection}\n`;
  let artifact = "final.md";
  try {
    writeTextAtomic(finalPath, finalText);
    artifact = "record.json";
    store.updateRecord(outputDir, meetingDate, {
      status: "published",
      publishedAt: now().toISOString(),
      wikiVersion: result.remote.version,
      provider,
      finalLines: bodyLines(finalText).length,
    }, { now });
    artifact = "INDEX.md";
    store.writeIndex(outputDir);
  } catch (cause) {
    const error = codedError("WEEKLY_PUBLISH_ARCHIVE_FAILED",
      `${meetingDate} 위키 버전 ${result.remote.version} 확인 후 로컬 ${artifact} 저장에 실패했다. 재게시하지 말고 로컬 기록을 확인한다. 원래 오류: ${cause.message}`);
    error.cause = cause;
    throw error;
  }
  await notes.closeCompleted();
  return { status: "published", changed: Boolean(result.changed), wikiVersion: result.remote.version, finalPath };
}

module.exports = { publishApproved };
