// 주간보고 산출물 저장소 — <outputDir>/weekly/<회의일>/ 한 곳에 한 주의 파일을 둔다.
const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomic, writeTextAtomic } = require("./report-artifact");
const { writeImmutableArtifact } = require("./report-run");
const { bodyLines } = require("./weekly-draft-numbers");

const WEEK_FILES = {
  snapshot: "snapshot.json",
  draft: "draft.md",
  evidence: "evidence.md",
  questions: "questions.md",
  sourcesOpened: "sources-opened.md",
  check: "check.md",
  final: "final.md",
  record: "record.json",
  newSince: "new-since-last.md",
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function assertMeetingDate(value) {
  if (typeof value === "string" && DATE_PATTERN.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d) return value;
  }
  throw codedError("WEEKLY_DATE_INVALID", `회의일은 실제 날짜의 YYYY-MM-DD 형식이어야 한다: ${JSON.stringify(value)}`);
}

function toMeetingDateObject(value) {
  return new Date(`${value}T00:00:00`);
}

function weeklyRoot(outputDir) {
  return path.join(outputDir, "weekly");
}

function weekDir(outputDir, meetingDate) {
  return path.join(weeklyRoot(outputDir), assertMeetingDate(meetingDate));
}

function weekFile(outputDir, meetingDate, key) {
  if (!Object.prototype.hasOwnProperty.call(WEEK_FILES, key)) {
    throw codedError("WEEKLY_FILE_UNKNOWN", `알 수 없는 주간 파일 키: ${JSON.stringify(key)}`);
  }
  return path.join(weekDir(outputDir, meetingDate), WEEK_FILES[key]);
}

function readRecord(outputDir, meetingDate) {
  const file = weekFile(outputDir, meetingDate, "record");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value;
  } catch (cause) {
    const error = codedError("WEEKLY_RECORD_INVALID", `record.json을 읽을 수 없다: ${file}`);
    error.cause = cause;
    throw error;
  }
}

function updateRecord(outputDir, meetingDate, patch, options = {}) {
  const now = options.now || (() => new Date());
  const current = readRecord(outputDir, meetingDate) || {};
  const next = { ...current, ...patch, meetingDate, updatedAt: now().toISOString() };
  writeJsonAtomic(weekFile(outputDir, meetingDate, "record"), next);
  return next;
}

function listWeeks(outputDir) {
  let entries;
  try {
    entries = fs.readdirSync(weeklyRoot(outputDir), { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((e) => e.isDirectory() && DATE_PATTERN.test(e.name))
    .map((e) => e.name)
    .filter((name) => {
      try { assertMeetingDate(name); return true; } catch { return false; }
    })
    .sort();
}

function previousFinals(outputDir, meetingDate, limit = 5) {
  assertMeetingDate(meetingDate);
  return listWeeks(outputDir)
    .filter((d) => d < meetingDate)
    .reverse()
    .map((d) => ({ meetingDate: d, path: weekFile(outputDir, d, "final") }))
    .filter((f) => fs.existsSync(f.path))
    .slice(0, limit);
}

// 한 주의 수집은 그 회의일 7일 전 06:00(KST)에 시작한다. 수집 시작 시각에서 이 스냅샷이 다루는 첫 회의일을 얻는다.
// 회의를 건너뛰어 여러 주를 모은 스냅샷이면 건너뛴 회의일이 나오고, 시작 시각이 없거나 읽을 수 없으면 이번 회의일이다.
function firstMeeting(meetingDate, rangeStart) {
  const start = new Date(rangeStart ?? NaN);
  if (Number.isNaN(start.getTime())) return meetingDate;
  const first = kstText(new Date(start.getTime() + 7 * DAY_MS)).slice(0, 10);
  return first < meetingDate ? first : meetingDate;
}

// carried는 건너뛴 회의의 최종본(이번에 함께 싣는다), presented는 그보다 앞서 이미 발표한 최종본이다.
function splitFinals(outputDir, meetingDate, first) {
  return {
    carried: previousFinals(outputDir, meetingDate, Infinity).filter((f) => f.meetingDate >= first),
    presented: previousFinals(outputDir, first),
  };
}

// 승인 전에 올린 채 남은 최종본인지 본다. 이 표시가 없는 이전 기록과 깨진 기록은 승인 여부를 묻지 않는다.
function isUnapproved(outputDir, meetingDate) {
  try {
    return readRecord(outputDir, meetingDate)?.approved === false;
  } catch (error) {
    if (error.code === "WEEKLY_RECORD_INVALID") return false;
    throw error;
  }
}

function kstText(date) {
  return date.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" });
}

function kstMinute(iso) {
  return kstText(new Date(iso)).slice(0, 16);
}

function kstStamp(date) {
  return kstText(date).replace(/[-:]/g, "").replace(" ", "-");
}

const STATUS_LABEL = { draft: "초안", published: "게시", seeded: "이관" };

function minuteCell(iso) {
  return iso ? kstMinute(iso) : "-";
}

function checkCell(check) {
  if (!check || typeof check !== "object") return "-";
  const { numbersWithoutEvidence: a, snapshotQuotesMissing: b, guideViolations: c } = check;
  if (a === undefined && b === undefined && c === undefined) return "-";
  const { snapshotQuotesWeak: w, valuesNotInQuote: v } = check;
  const extra = w === undefined && v === undefined ? "" : ` · 인용 없음/짧음 ${w ?? "-"} · 값이 인용에 없음 ${v ?? "-"}`;
  return `근거 없음 ${a ?? "-"} · 인용 불일치 ${b ?? "-"} · 기준 위반 ${c ?? "-"}${extra}`;
}

function valueCell(value) {
  return value === undefined || value === null ? "-" : String(value);
}

function indexRow(outputDir, meetingDate) {
  let record;
  try {
    record = readRecord(outputDir, meetingDate);
  } catch (error) {
    if (error.code !== "WEEKLY_RECORD_INVALID") throw error;
    return `| ${meetingDate} | 기록 손상 | - | - | - | - | - |`;
  }
  if (!record) return `| ${meetingDate} | 기록 없음 | - | - | - | - | - |`;
  const pending = record.status === "published" && record.approved === false ? "(승인 전)" : "";
  return `| ${meetingDate} | ${STATUS_LABEL[record.status] || valueCell(record.status)}${pending} | ${minuteCell(record.collectedAt)} | ${checkCell(record.check)} | ${minuteCell(record.publishedAt)} | ${valueCell(record.wikiVersion)} | ${valueCell(record.finalLines)} |`;
}

function renderIndex(outputDir) {
  const lines = [
    "# 주간보고 산출물 현황",
    "",
    "| 회의일 | 상태 | 수집 | 점검 | 게시 | 위키 버전 | 최종본 줄 수 |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const d of listWeeks(outputDir).reverse()) lines.push(indexRow(outputDir, d));
  return `${lines.join("\n")}\n`;
}

function writeIndex(outputDir) {
  const file = path.join(weeklyRoot(outputDir), "INDEX.md");
  writeTextAtomic(file, renderIndex(outputDir));
  return file;
}

function seedWeek(outputDir, meetingDate, { finalPath, snapshotPath }, options = {}) {
  const finalTarget = weekFile(outputDir, meetingDate, "final");
  const snapshotTarget = weekFile(outputDir, meetingDate, "snapshot");
  const hasFinal = fs.existsSync(finalTarget);
  const addSnapshot = Boolean(snapshotPath) && !fs.existsSync(snapshotTarget);
  const record = readRecord(outputDir, meetingDate);
  const needsRecord = record?.status !== "published" && (!hasFinal || !record?.seededFrom);

  if (hasFinal && !addSnapshot && !needsRecord) return { seeded: false, reason: "final_exists" };
  const finalText = fs.readFileSync(finalPath, "utf8");
  if (hasFinal && fs.readFileSync(finalTarget, "utf8") !== finalText) {
    throw codedError("WEEKLY_SEED_FINAL_MISMATCH", `보관된 최종본과 --final 원본이 달라 이관을 계속할 수 없다: ${finalTarget}`);
  }
  const snapshotText = addSnapshot ? fs.readFileSync(snapshotPath, "utf8") : null;
  if (!hasFinal) writeImmutableArtifact(finalTarget, finalText);
  if (addSnapshot) writeImmutableArtifact(snapshotTarget, snapshotText);
  if (needsRecord) {
    updateRecord(outputDir, meetingDate, {
      status: hasFinal ? (record?.status || "seeded") : "seeded",
      finalLines: bodyLines(finalText).length,
      seededFrom: finalPath,
    }, options);
  }
  if (!hasFinal) return { seeded: true };
  return { seeded: false, reason: "completed_existing", addedSnapshot: addSnapshot, updatedRecord: needsRecord };
}

module.exports = {
  WEEK_FILES,
  assertMeetingDate,
  toMeetingDateObject,
  weeklyRoot,
  weekDir,
  weekFile,
  readRecord,
  updateRecord,
  listWeeks,
  previousFinals,
  firstMeeting,
  splitFinals,
  isUnapproved,
  renderIndex,
  writeIndex,
  seedWeek,
  kstMinute,
  kstStamp,
};
