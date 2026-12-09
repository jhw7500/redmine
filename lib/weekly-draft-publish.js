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
