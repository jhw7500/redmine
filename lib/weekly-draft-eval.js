// 재현 평가 입력 묶음 — 그 주의 최종본을 보지 않고 초안을 다시 만들 수 있게 입력만 모은다.
const fs = require("node:fs");
const path = require("node:path");
const store = require("./weekly-draft-store");
const { writeTextAtomic } = require("./report-artifact");

const README = [
  "# 재현 평가 입력 (<회의일>)",
  "",
  "후보 초안을 만드는 쪽은 이 폴더의 input/만 읽는다. `out/weekly/<회의일>/`와 위키의 그 주 페이지는 열지 않는다.",
  "작성 기준에 나오는 외부 예시집(guide-examples.md)은 실제 보고서에서 발췌했으므로 평가 중에는 열지 않는다.",
  "산출물(draft.md, evidence.md, questions.md, sources-opened.md)은 이 폴더에 쓴다.",
  "채점: `node scripts/weekly-draft.js score <회의일> --candidate <이 폴더>/draft.md --out <이 폴더>/score.md`. 항목 단위 판정은 사람이 읽어 items.md에 적는다.",
  "",
].join("\n");

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// 작성 기준을 다르게 적용해야 하는 이전 최종본만 적는다.
function finalNotes(outputDir, meetingDate, snapshotText) {
  let snapshot = null;
  try { snapshot = JSON.parse(snapshotText); } catch { /* 읽을 수 없는 스냅샷은 한 주로 본다 */ }
  const first = store.firstMeeting(meetingDate, snapshot?.range?.startInclusive);
  const lines = store.previousFinals(outputDir, meetingDate).flatMap((final) => {
    const notes = [];
    if (final.meetingDate >= first) notes.push("함께 실을 최종본(건너뛴 회의)");
    if (store.isUnapproved(outputDir, final.meetingDate)) notes.push("승인 전");
    return notes.length ? [`- input/finals/${final.meetingDate}.md: ${notes.join(", ")}`] : [];
  });
  return lines.length ? `\n${lines.join("\n")}\n` : "";
}

function prepareEval(outputDir, meetingDate, { guidePath, now = () => new Date() }) {
  store.assertMeetingDate(meetingDate);
  const snapshotFile = store.weekFile(outputDir, meetingDate, "snapshot");
  const finalFile = store.weekFile(outputDir, meetingDate, "final");
  const missing = [snapshotFile, finalFile].filter((f) => !fs.existsSync(f));
  if (missing.length) {
    throw codedError("WEEKLY_EVAL_INPUT_MISSING", `재현 평가에 필요한 파일이 없다: ${missing.join(", ")}`);
  }
  const parent = path.join(store.weeklyRoot(outputDir), "_eval", meetingDate);
  const dir = path.join(parent, store.kstStamp(now()));
  const alreadyExists = () => codedError("WEEKLY_EVAL_EXISTS", `이미 있는 평가 폴더다: ${dir}`);
  if (fs.existsSync(dir)) throw alreadyExists();

  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, ".prepare-"));
  try {
    const inputDir = path.join(staging, "input");
    const snapshotText = fs.readFileSync(snapshotFile, "utf8");
    writeTextAtomic(path.join(inputDir, "snapshot.json"), snapshotText);
    writeTextAtomic(path.join(inputDir, "writing-guide.md"), fs.readFileSync(guidePath, "utf8"));
    for (const earlier of store.previousFinals(outputDir, meetingDate)) {
      writeTextAtomic(path.join(inputDir, "finals", `${earlier.meetingDate}.md`), fs.readFileSync(earlier.path, "utf8"));
    }
    writeTextAtomic(path.join(staging, "README.md"), README + finalNotes(outputDir, meetingDate, snapshotText));
    // 준비 중에는 비공개로 두고 완성본에는 일반 입력 폴더와 같은 접근 권한을 준다.
    fs.chmodSync(staging, fs.statSync(inputDir).mode & 0o7777);
    fs.renameSync(staging, dir);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    if (error.syscall === "rename" && error.dest === dir && ["ENOTEMPTY", "EEXIST"].includes(error.code)) {
      throw alreadyExists();
    }
    throw error;
  }
  return { dir, inputDir: path.join(dir, "input") };
}

module.exports = { prepareEval };
