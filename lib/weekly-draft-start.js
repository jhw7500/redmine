// 초안용 수집 — 다음 회의일의 소스 스냅샷을 주 폴더에 모은다.
const fs = require("node:fs");
const path = require("node:path");
const store = require("./weekly-draft-store");
const { collectSnapshot } = require("./report-snapshot");
const { dateRange } = require("./report-range");
const { targetWednesday, formatDate } = require("./publisher");
const { writeTextAtomic } = require("./report-artifact");
const { findUncollectedRepos } = require("./uncollected-repos");

const REFRESH_FAILED_NAME = "snapshot-refresh-failed.json";
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MAX_CARRY_DAYS = 28;
const NOTION_DB_NAMES = { projects: "Projects", decisionLog: "Decision Log", knowledgeBase: "Knowledge Base", references: "References" };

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

function assertFromMeeting(fromMeeting, meetingDate) {
  store.assertMeetingDate(fromMeeting);
  const days = (Date.parse(meetingDate) - Date.parse(fromMeeting)) / DAY_MS;
  if (days >= 0 && days <= MAX_CARRY_DAYS) return fromMeeting;
  throw codedError("WEEKLY_FROM_MEETING_INVALID", `건너뛴 회의일은 회의일(${meetingDate})과 같거나 그 전 ${MAX_CARRY_DAYS}일 안이어야 한다: ${fromMeeting}`);
}

// 지난 최종본이 검토한 곳의 끝에서 시작한다. 게시할 때 적은 표시가 없으면 그 회의일 06:00(KST)까지 본 것으로 친다.
// 최종본이 없거나 너무 오래됐으면 평소처럼 회의일 7일 전 06:00에 시작한다.
function collectionStart(outputDir, first) {
  const week = (date) => dateRange(store.toMeetingDateObject(date), {});
  const usual = week(first).start;
  const [last] = store.previousFinals(outputDir, first, 1);
  if (!last) return usual;
  const mark = new Date(store.readRecordIfValid(outputDir, last.meetingDate)?.reviewedRange?.end ?? NaN);
  const reviewed = Number.isNaN(mark.getTime()) ? new Date(week(last.meetingDate).endExclusive) : mark;
  return usual - reviewed > MAX_CARRY_DAYS * DAY_MS ? usual : reviewed;
}

async function startWeek(config, meetingDate, options = {}) {
  const now = options.now || (() => new Date());
  const collect = options.collect || collectSnapshot;
  const outputDir = config.env.outputDir;
  store.assertMeetingDate(meetingDate);
  const dateObj = store.toMeetingDateObject(meetingDate);
  const dir = store.weekDir(outputDir, meetingDate);
  const snapshotPath = store.weekFile(outputDir, meetingDate, "snapshot");

  const previous = options.refresh && fs.existsSync(snapshotPath) ? readSnapshotFile(snapshotPath) : null;
  // 건너뛴 회의일을 주지 않으면 앞서 요청한 것을 이어받는다. 구간이 말없이 한 주로 줄지 않게 한다.
  const first = options.fromMeeting
    ? assertFromMeeting(options.fromMeeting, meetingDate)
    : (store.readRecord(outputDir, meetingDate)?.fromMeeting ?? meetingDate);
  const cutoff = dateRange(dateObj, {}).end;
  const start = collectionStart(outputDir, first);
  const current = now();
  // Notion 생성 시각이 분 단위라 분 중간에서 자르면 그 분에 만든 페이지가 다음 보고서에서도 빠진다.
  const end = current.getTime() < cutoff.getTime() ? new Date(Math.floor(current.getTime() / MINUTE_MS) * MINUTE_MS - 1) : cutoff;
  if (end.getTime() < start.getTime()) {
    throw codedError("WEEKLY_RANGE_EMPTY", `수집 구간의 끝(${end.toISOString()})이 시작(${start.toISOString()})보다 앞이다`);
  }
  const range = dateRange(dateObj, { START_DATE: start.toISOString(), END_DATE: end.toISOString() });

  let collectPath = snapshotPath;
  let failedPath = null;
  if (fs.existsSync(snapshotPath)) {
    if (!options.refresh) {
      throw codedError("WEEKLY_SNAPSHOT_EXISTS", `이미 수집한 스냅샷이 있다: ${snapshotPath}. 새로 수집하려면 --refresh를 붙인다.`);
    }
    // 새 수집은 임시 파일에 받는다. 봉인된 결과일 때만 snapshot.json을 바꾼다.
    // 이름은 snapshot.<stamp>.json 보관본이나 *.snapshot.json과 겹치지 않게 둔다.
    failedPath = path.join(dir, REFRESH_FAILED_NAME);
    fs.rmSync(failedPath, { force: true });
    collectPath = failedPath;
  }
  // 수집이 실패해도 요청이 남도록 먼저 적는다.
  if (options.fromMeeting) store.updateRecord(outputDir, meetingDate, { fromMeeting: first }, { now });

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

  // 앞 수집이 덜 됐으면 그때 없던 줄만 "새 줄"로 남아 나머지를 놓친다. 목록을 두지 않고 전체를 읽게 한다.
  let newSincePath = store.weekFile(outputDir, meetingDate, "newSince");
  if (previous?.status !== "sealed") {
    fs.rmSync(newSincePath, { force: true });
    newSincePath = null;
  } else {
    const lines = newLines(previous, snapshot);
    writeTextAtomic(newSincePath, `# 지난 수집 이후 새로 생긴 소스 줄\n\n${lines.join("\n")}${lines.length ? "\n" : ""}`);
  }

  const existing = store.readRecord(outputDir, meetingDate);
  const patch = {
    collectedAt: snapshot.collectedAt,
    snapshotRange: { start: range.start.toISOString(), end: range.end.toISOString() },
  };
  if (!["published", "seeded"].includes(existing?.status)) patch.status = "draft";
  store.updateRecord(outputDir, meetingDate, patch, { now });
  store.writeIndex(outputDir);

  // PR을 다 읽지 못해도 커밋으로 수집은 끝난다. 다음 수집은 이번 구간 뒤부터라 빠진 PR이 다시 오지 않는다.
  const { status, errors = [] } = snapshot.sources?.git?.changeEvidence || {};
  // 커밋이 250개를 넘어 커밋 목록만 잘린 PR은 수집된 것이라 뺀다.
  const unreadPulls = [...new Set(errors.filter(({ stage, message }) => String(stage).startsWith("pull-") && !/250-commit response limit/.test(message))
    .map(({ repository, message }) => `${repository}: ${String(message).split("\n")[0].slice(0, 160)}`))];
  if (status === "skipped") unreadPulls.push("모든 저장소: PR을 하나도 읽지 않았다(GITHUB_TOKEN 확인)");
  if (unreadPulls.length) console.warn(`[start] GitHub PR을 다 읽지 못해 빠진 것이 있을 수 있다. 승인 게시 전에 --refresh로 다시 수집한다.\n${unreadPulls.join("\n")}`);

  const dropped = (snapshot.droppedEvidence || []).map(({ repo, ref, kind }) => `${repo} ${ref} (${kind})`);

  const skippedUpdates = (snapshot.skippedPageUpdates || []).map(({ db, pageId, title, reason }) =>
    `${pageId ? `${title || `페이지 ${pageId}`} (${NOTION_DB_NAMES[db]})` : `${NOTION_DB_NAMES[db]} 전체`}: ${reason}`);
  if (skippedUpdates.length) console.warn(`[start] 전에 만든 Notion 페이지에 이어 쓴 내용을 다 모으지 못했다. 보고할 내용이 있으면 --refresh로 다시 수집하거나 직접 적는다.\n${skippedUpdates.join("\n")}`);

  const uncollected = findUncollectedRepos(config, range).map(({ name, commits }) => `${name}: ${commits === null ? "git이 읽지 못해 커밋이 있는지 모름" : `커밋 ${commits}건`}`);
  if (uncollected.length) console.warn(`[start] 수집 목록(repo-config.json)에 없는 저장소에 이번 구간의 커밋이 있거나, 있는지 확인하지 못했다. 보고할 저장소면 목록에 넣고, 아니면 .env의 UNCOLLECTED_REPOS_IGNORE에 적는다.\n${uncollected.join("\n")}`);

  return { dir, snapshotPath, range: { start: range.start, end: range.end }, newSincePath, unreadPulls, dropped, skippedUpdates, uncollected };
}

function formatStartGuide(outputDir, meetingDate) {
  const dir = store.weekDir(outputDir, meetingDate);
  const range = store.readRecord(outputDir, meetingDate)?.snapshotRange;
  const first = store.firstMeeting(outputDir, meetingDate);
  const { carried, presented: [latest, ...earlier] } = store.splitFinals(outputDir, meetingDate, first);
  const item = (label, final) => `   ${label}: ${final.path}${store.isUnapproved(outputDir, final.meetingDate) ? " (승인 전)" : ""}`;
  const carry = "함께 실을 최종본(건너뛴 회의)";
  const lines = [
    `${meetingDate} 회의용 소스를 수집했다.`,
    ...(range ? [`수집 구간: ${store.kstMinute(range.start)} ~ ${store.kstMinute(Date.parse(range.end) + 1)}${first < meetingDate ? ` (${first} 회의분부터)` : ""}`] : []),
    "",
    "다음 일:",
    `1. 읽을 것: ${path.join(dir, "snapshot.json")}`,
    ...carried.map((final) => item(carry, final)),
    ...(first < meetingDate && !carried.length ? [`   ${carry}: 없다`] : []),
    latest ? item("지난 최종본", latest) : "   지난 최종본: 아직 없다",
    ...earlier.map((final) => item("이전 최종본", final)),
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
