// 화요일 수집 — 다음 회의일의 소스 스냅샷을 주 폴더에 모은다.
const fs = require("node:fs");
const path = require("node:path");
const store = require("./weekly-draft-store");
const { collectSnapshot } = require("./report-snapshot");
const { dateRange } = require("./report-range");
const { targetWednesday, formatDate } = require("./publisher");
const { writeTextAtomic } = require("./report-artifact");

const REFRESH_FAILED_NAME = "snapshot-refresh-failed.json";

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function readSnapshotFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// 기존 collectedAt이 날짜로 읽히지 않으면 파일 수정 시각을 쓴다.
function previousCollectedAt(file, previous) {
  const parsed = new Date(previous && previous.collectedAt);
  if (previous && previous.collectedAt && !Number.isNaN(parsed.getTime())) return parsed;
  return fs.statSync(file).mtime;
}

function sourceLines(snapshot) {
  const raw = snapshot && typeof snapshot.rawContent === "string" ? snapshot.rawContent : "";
  return raw.split("\n").map((l) => l.trim()).filter(Boolean);
}

function newLines(previous, current) {
  const seen = new Set(sourceLines(previous));
  return sourceLines(current).filter((l) => !seen.has(l));
}

function archiveSnapshot(snapshotPath, stamp) {
  const prefix = path.join(path.dirname(snapshotPath), `snapshot.${stamp}`);
  for (let index = 0; ; index++) {
    const archive = index === 0 ? `${prefix}.json` : `${prefix}.${index}.json`;
    try {
      fs.copyFileSync(snapshotPath, archive, fs.constants.COPYFILE_EXCL);
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

async function startWeek(config, meetingDate, options = {}) {
  const now = options.now || (() => new Date());
  const collect = options.collect || collectSnapshot;
  const outputDir = config.env.outputDir;
  store.assertMeetingDate(meetingDate);
  const dateObj = store.toMeetingDateObject(meetingDate);
  const dir = store.weekDir(outputDir, meetingDate);
  const snapshotPath = store.weekFile(outputDir, meetingDate, "snapshot");

  const defaults = dateRange(dateObj, {});
  const current = now();
  const end = current.getTime() < defaults.end.getTime() ? current : defaults.end;
  if (end.getTime() < defaults.start.getTime()) {
    throw codedError("WEEKLY_RANGE_EMPTY", `수집 구간의 끝(${end.toISOString()})이 시작(${defaults.start.toISOString()})보다 앞이다`);
  }
  const range = dateRange(dateObj, { START_DATE: defaults.start.toISOString(), END_DATE: end.toISOString() });

  let previous = null;
  let collectPath = snapshotPath;
  let failedPath = null;
  if (fs.existsSync(snapshotPath)) {
    if (!options.refresh) {
      throw codedError("WEEKLY_SNAPSHOT_EXISTS", `이미 수집한 스냅샷이 있다: ${snapshotPath}. 새로 수집하려면 --refresh를 붙인다.`);
    }
    previous = readSnapshotFile(snapshotPath);
    // 새 수집은 임시 파일에 받는다. 봉인된 결과일 때만 snapshot.json을 바꾼다.
    // 이름은 snapshot.<stamp>.json 보관본이나 *.snapshot.json과 겹치지 않게 둔다.
    failedPath = path.join(dir, REFRESH_FAILED_NAME);
    fs.rmSync(failedPath, { force: true });
    collectPath = failedPath;
  }

  const result = await collect(
    { ...config, env: { ...config.env, reportDepth: 3, outputDir: dir, snapshotPath: collectPath } },
    dateObj,
    { snapshotPath: collectPath, deps: { dateRange: () => range } },
  );
  const snapshot = result.snapshot;
  if (!snapshot || snapshot.status !== "sealed") {
    const failures = snapshot && Array.isArray(snapshot.failures) ? snapshot.failures : [];
    throw codedError(
      "WEEKLY_COLLECT_PARTIAL",
      `수집이 끝까지 되지 않았다(status: ${snapshot ? snapshot.status : "none"}). failures: ${failures.length ? failures.join("; ") : "(없음)"}. 원인을 고친 뒤 --refresh로 다시 수집한다.`,
    );
  }
  if (failedPath) {
    const stamp = store.kstStamp(previousCollectedAt(snapshotPath, previous));
    archiveSnapshot(snapshotPath, stamp);
    fs.renameSync(failedPath, snapshotPath);
  }

  let newSincePath = null;
  if (previous) {
    newSincePath = store.weekFile(outputDir, meetingDate, "newSince");
    const lines = newLines(previous, snapshot);
    writeTextAtomic(newSincePath, `# 지난 수집 이후 새로 생긴 소스 줄\n\n${lines.join("\n")}${lines.length ? "\n" : ""}`);
  }

  const existing = store.readRecord(outputDir, meetingDate);
  const patch = {
    collectedAt: snapshot.collectedAt,
    snapshotRange: { start: range.start.toISOString(), end: range.end.toISOString() },
  };
  if (!existing || existing.status !== "published") patch.status = "draft";
  store.updateRecord(outputDir, meetingDate, patch, { now });
  store.writeIndex(outputDir);

  return { dir, snapshotPath, range: { start: range.start, end: range.end }, newSincePath };
}

function formatStartGuide(outputDir, meetingDate) {
  const dir = store.weekDir(outputDir, meetingDate);
  const [latest, ...earlier] = store.previousFinals(outputDir, meetingDate);
  const lines = [
    `${meetingDate} 회의용 소스를 수집했다.`,
    "",
    "다음 일:",
    `1. 읽을 것: ${path.join(dir, "snapshot.json")}`,
    latest ? `   지난 최종본: ${latest.path}` : "   지난 최종본: 아직 없다",
    ...earlier.map(final => `   이전 최종본: ${final.path}`),
    "   작성 기준: docs/weekly-report-writing-guide.md",
    `   예시 모음: ${path.join(outputDir, "weekly", "guide-examples.md")}`,
    `2. 쓸 것(${dir}): draft.md, evidence.md, questions.md, sources-opened.md`,
    `3. 점검: node scripts/weekly-draft.js check ${meetingDate}`,
  ];
  return `${lines.join("\n")}\n`;
}

function defaultMeetingDate() {
  return formatDate(targetWednesday(new Date()));
}

module.exports = { startWeek, formatStartGuide, defaultMeetingDate };
