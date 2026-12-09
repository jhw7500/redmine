// 작성자 승인 게시 — 기존 update 승인 경로를 감싸고, 게시한 본문을 final.md로 보관한다.
const fs = require("node:fs");
const { update: defaultUpdate } = require("./publisher");
const { bodyLines } = require("./weekly-draft-numbers");
const { writeTextAtomic } = require("./report-artifact");
const store = require("./weekly-draft-store");

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// 게시 전 초안 구조 검사. update()는 작성자가 y를 넣은 뒤에야 머리줄을 세고 맨 끝 서명만 떼므로,
// 여기서 먼저 막아 승인 질문에 가기 전에 실제 원인을 알린다.
function assertDraftStructure(header, draft, draftPath) {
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
  // 두 표시는 weekly-draft-numbers.js의 bodyLines가 본문 읽기를 멈추는 기준과 같다.
  const marked = [];
  draft.split("\n").forEach((line, index) => {
    const t = line.trimStart();
    if (t.startsWith("*작성:") || t.startsWith("**검토 필요(자동)**")) marked.push(index + 1);
  });
  if (marked.length > 0) {
    throw codedError("WEEKLY_DRAFT_SIGNATURE", `초안에 서명(*작성:) 또는 검토 필요 표시 줄이 있다(${marked.join(", ")}번째 줄). 서명은 게시할 때 붙으므로 지우고 다시 실행한다: ${draftPath}`);
  }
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
  const result = await update(
    { ...config, env: { ...config.env, wikiUrl: "", outputPath: draftPath } },
    store.toMeetingDateObject(meetingDate),
    { draftContent, generationProvider: provider },
  );
  if (!result) return { status: "not_published" };
  const finalPath = store.weekFile(outputDir, meetingDate, "final");
  const finalText = `${result.finalSection}\n`;
  writeTextAtomic(finalPath, finalText);
  store.updateRecord(outputDir, meetingDate, {
    status: "published",
    publishedAt: now().toISOString(),
    wikiVersion: result.remote.version,
    provider,
    finalLines: bodyLines(finalText).length,
  }, { now });
  store.writeIndex(outputDir);
  return { status: "published", changed: Boolean(result.changed), wikiVersion: result.remote.version, finalPath };
}

module.exports = { publishApproved };
