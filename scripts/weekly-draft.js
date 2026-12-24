#!/usr/bin/env node
// 주간보고 초안 작성과 게시를 돕는 CLI.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { loadConfig } = require("../lib/config");
const store = require("../lib/weekly-draft-store");
const { scoreSections, renderScore } = require("../lib/weekly-draft-score");
const { writeTextAtomic } = require("../lib/report-artifact");
const { prepareEval } = require("../lib/weekly-draft-eval");
const { runCheck } = require("../lib/weekly-draft-check");
const { publishApproved } = require("../lib/weekly-draft-publish");
const { startWeek, formatStartGuide, defaultMeetingDate } = require("../lib/weekly-draft-start");
const { autoDraft } = require("../lib/weekly-draft-auto");
const { linkDocument } = require("../lib/weekly-draft-link");
const { updateCandidates, renderCandidates } = require("../lib/weekly-draft-link-candidates");
const { withoutLinks } = require("../lib/weekly-draft-link-lines");

const USAGE = [
  "사용법: node scripts/weekly-draft.js <명령> [회의일] [옵션]",
  "  status",
  "  start [회의일] [--from-meeting <건너뛴 회의일>] [--refresh]",
  "  seed <회의일> --final <경로> [--snapshot <경로>]",
  "  score <회의일> --candidate <경로> [--sources <경로>...] [--out <경로>]",
  "  eval-prepare <회의일>",
  "  check <회의일>",
  "  link <회의일> [<문서 번호|파일|주소> --under <draft.md 줄 번호> [--title <제목>] [--shared]]",
  "  publish <회의일> [--unreviewed] [--preview <미리보기 번호>] [--provider codex|claude]",
  "  auto [회의일] [--no-publish]",
].join("\n");

class UsageError extends Error {}

// 옵션 파서: --이름 값... 형태. 값이 여러 개인 옵션은 다음 --까지 모은다.
function parseOptions(args, allowed) {
  const options = {};
  const positional = [];
  let current = null;
  for (const arg of args) {
    if (arg.startsWith("--")) {
      if (!allowed.includes(arg)) throw new UsageError(`알 수 없는 옵션: ${arg}`);
      current = arg.slice(2);
      options[current] = options[current] || [];
    } else if (current) {
      options[current].push(arg);
    } else {
      positional.push(arg);
    }
  }
  return { options, positional };
}

function single(options, name, required) {
  const values = options[name];
  if (!values || values.length === 0) {
    if (required) throw new UsageError(`--${name} 값이 필요하다`);
    return undefined;
  }
  if (values.length > 1) throw new UsageError(`--${name}은 값 하나만 받는다`);
  return values[0];
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command === "status") {
    const { positional } = parseOptions(rest, []);
    if (positional.length) throw new UsageError("status는 인자를 받지 않는다");
    return { command };
  }
  if (command === "start") {
    const args = rest.filter((arg) => arg !== "--refresh");
    const refreshCount = rest.length - args.length;
    if (refreshCount > 1) throw new UsageError("--refresh는 한 번만 지정할 수 있다");
    const { options, positional } = parseOptions(args, ["--from-meeting"]);
    if (positional.length > 1) throw new UsageError("start에는 회의일이 하나까지만 받는다");
    const fromMeeting = options["from-meeting"] && store.assertMeetingDate(single(options, "from-meeting", true));
    return { command, meetingDate: positional.length ? store.assertMeetingDate(positional[0]) : defaultMeetingDate(), refresh: refreshCount === 1, fromMeeting };
  }
  if (command === "eval-prepare" || command === "check") {
    const { positional } = parseOptions(rest, []);
    if (positional.length !== 1) throw new UsageError(`${command}에는 회의일이 하나 필요하다`);
    return { command, meetingDate: store.assertMeetingDate(positional[0]) };
  }
  if (command === "link") {
    const args = rest.filter((arg) => arg !== "--shared");
    const { options, positional } = parseOptions(args, ["--under", "--title"]);
    const [meetingDate, target, ...extra] = positional;
    if (!meetingDate || extra.length) throw new UsageError("link에는 회의일 하나와 문서 하나를 준다");
    const parsed = { command, meetingDate: store.assertMeetingDate(meetingDate) };
    if (!target) {
      if (rest.length > 1) throw new UsageError("링크할 문서를 준다");
      return parsed;
    }
    const under = single(options, "under", true);
    if (!/^[1-9]\d*$/.test(under)) throw new UsageError(`--under는 draft.md의 줄 번호를 받는다: ${under}`);
    return { ...parsed, target, under: Number(under), title: single(options, "title"), shared: args.length < rest.length };
  }
  if (command === "publish") {
    const args = rest.filter((arg) => arg !== "--unreviewed");
    const unreviewedCount = rest.length - args.length;
    if (unreviewedCount > 1) throw new UsageError("--unreviewed는 한 번만 지정할 수 있다");
    const { options, positional } = parseOptions(args, ["--provider", "--preview"]);
    if (positional.length !== 1) throw new UsageError("publish에는 회의일이 하나 필요하다");
    const provider = options.provider ? single(options, "provider", true) : "claude";
    if (provider !== "codex" && provider !== "claude") throw new UsageError(`--provider는 codex 또는 claude만 받는다: ${provider}`);
    if (unreviewedCount && options.preview) throw new UsageError("--preview는 승인 게시에만 쓴다. --unreviewed와 함께 쓰지 않는다");
    return { command, meetingDate: store.assertMeetingDate(positional[0]), provider, unreviewed: unreviewedCount === 1, preview: options.preview && single(options, "preview", true) };
  }
  if (command === "auto") {
    const args = rest.filter((arg) => arg !== "--no-publish");
    if (rest.length - args.length > 1) throw new UsageError("--no-publish는 한 번만 지정할 수 있다");
    const { positional } = parseOptions(args, []);
    if (positional.length > 1) throw new UsageError("auto에는 회의일이 하나까지만 받는다");
    return { command, meetingDate: positional.length ? store.assertMeetingDate(positional[0]) : defaultMeetingDate(), publish: args.length === rest.length };
  }
  if (command === "seed" || command === "score") {
    const allowed = command === "seed" ? ["--final", "--snapshot"] : ["--candidate", "--sources", "--out"];
    const { options, positional } = parseOptions(rest, allowed);
    if (positional.length !== 1) throw new UsageError(`${command}에는 회의일이 하나 필요하다`);
    const meetingDate = store.assertMeetingDate(positional[0]);
    if (command === "seed") {
      return { command, meetingDate, finalPath: single(options, "final", true), snapshotPath: single(options, "snapshot") };
    }
    const sources = options.sources;
    if (options.sources && sources.length === 0) throw new UsageError("--sources 값이 필요하다");
    return { command, meetingDate, candidatePath: single(options, "candidate", true), sources, outPath: single(options, "out") };
  }
  throw new UsageError(command ? `알 수 없는 명령: ${command}` : "명령이 필요하다");
}

function runStatus(outputDir, io) {
  store.writeIndex(outputDir);
  io.stdout.write(store.renderIndex(outputDir));
  return 0;
}

function runSeed(outputDir, args, io) {
  const result = store.seedWeek(outputDir, args.meetingDate, { finalPath: path.resolve(args.finalPath), snapshotPath: args.snapshotPath && path.resolve(args.snapshotPath) });
  store.writeIndex(outputDir);
  if (result.reason === "completed_existing") {
    const added = [result.addedSnapshot && "스냅샷", result.updatedRecord && "이관 기록"].filter(Boolean);
    io.stdout.write(`${args.meetingDate} 기존 최종본 유지 · 보완한 항목: ${added.join(", ")}\n`);
  } else {
    io.stdout.write(result.seeded ? `${args.meetingDate} 최종본을 이관했다\n` : `${args.meetingDate} 최종본이 이미 있어 그대로 둔다\n`);
  }
  return 0;
}

function warnIfUnapproved(outputDir, meetingDate, io) {
  if (store.isUnapproved(outputDir, meetingDate)) io.stderr.write(`${meetingDate} 최종본은 승인 전에 올린 글이다. 채점 결과는 참고로만 쓴다.\n`);
}

function runScore(outputDir, args, io) {
  const finalFile = store.weekFile(outputDir, args.meetingDate, "final");
  if (!fs.existsSync(finalFile)) {
    io.stderr.write(`${args.meetingDate}의 final.md가 없다: ${finalFile}\n`);
    return 1;
  }
  warnIfUnapproved(outputDir, args.meetingDate, io);
  const target = withoutLinks(fs.readFileSync(finalFile, "utf8"));
  const candidate = withoutLinks(fs.readFileSync(args.candidatePath, "utf8"));
  const sourceTexts = args.sources ? args.sources.map((p) => fs.readFileSync(p, "utf8")) : null;
  const text = renderScore(scoreSections(target, candidate, sourceTexts));
  if (args.outPath) writeTextAtomic(args.outPath, text);
  io.stdout.write(text);
  return 0;
}

function runEvalPrepare(outputDir, args, io) {
  const guidePath = path.resolve(__dirname, "../docs/weekly-report-writing-guide.md");
  const { dir } = prepareEval(outputDir, args.meetingDate, { guidePath });
  warnIfUnapproved(outputDir, args.meetingDate, io);
  io.stdout.write(`${dir}\n`);
  return 0;
}

function runCheckCommand(outputDir, args, io) {
  const { checkPath } = runCheck(outputDir, args.meetingDate);
  io.stdout.write(fs.readFileSync(checkPath, "utf8"));
  return 0;
}

async function runStart(config, args, io) {
  try {
    await startWeek(config, args.meetingDate, { refresh: args.refresh, fromMeeting: args.fromMeeting });
  } catch (error) {
    if (error.code === "WEEKLY_SNAPSHOT_EXISTS") {
      io.stderr.write("이미 수집한 스냅샷이 있다. 새로 수집하려면 --refresh를 붙인다.\n");
      return 1;
    }
    throw error;
  }
  io.stdout.write(formatStartGuide(config.env.outputDir, args.meetingDate));
  return 0;
}

async function runPublish(config, args, io) {
  // 입력 없는 실행은 update 안의 질문이 끝나지 않은 채 이벤트 루프가 비어 종료된다.
  // await 뒤의 코드는 실행되지 않으므로 beforeExit에서 잡는다.
  let settled = false;
  process.once("beforeExit", () => {
    if (settled) return;
    io.stderr.write("승인 입력을 받지 못해 게시하지 않았다. 터미널에서 직접 실행해 y를 입력하거나, 작성자가 게시를 지시한 뒤 --preview <번호>를 붙이고 y를 표준 입력으로 넣는다.\n");
    process.exitCode = 3;
  });
  let result;
  try {
    result = await publishApproved(config, args.meetingDate, { provider: args.provider, unreviewed: args.unreviewed, preview: args.preview });
  } finally {
    settled = true;   // 반환하든 던지든 update가 끝난 것이므로 beforeExit 처리기를 무장 해제한다
  }
  if (result.status === "published") {
    io.stdout.write(`게시했다${args.unreviewed ? "(승인: 없음)" : ""}: 위키 버전 ${result.wikiVersion}, 최종본 ${result.finalPath}\n`);
    return 0;
  }
  io.stderr.write("게시하지 않았다 (승인하지 않았거나 바뀐 내용이 없다).\n");
  return 3;
}

async function runAuto(config, args, io) {
  const { status, messagePath } = await autoDraft(config, args.meetingDate, { publish: args.publish });
  io.stdout.write(`${args.meetingDate} 자동 초안: ${status}${messagePath ? ` (알린 내용: ${messagePath})` : ""}\n`);
  return 0;
}

async function runLink(config, args, io) {
  const { outputDir } = config.env;
  if (!args.target) {
    const file = store.weekFile(outputDir, args.meetingDate, "snapshot");
    if (!fs.existsSync(file)) {
      io.stderr.write(`수집한 스냅샷이 없다. 먼저 start로 수집한다: ${file}\n`);
      return 1;
    }
    const since = new Date(JSON.parse(fs.readFileSync(file, "utf8")).range.startInclusive);
    io.stdout.write(`${renderCandidates(await updateCandidates(outputDir, args.meetingDate, { since, until: new Date() }))}\n`);
    return 0;
  }
  const { parent, line, reused } = await linkDocument(config, args.meetingDate, args);
  if (reused !== undefined) io.stdout.write(reused ? "같은 파일이 파일 탭에 있어 그 파일을 링크했다.\n" : "파일 탭에 올렸다.\n");
  io.stdout.write(`${parent}\n${line}\n위키에는 아직 올리지 않았다. 다시 올리려면 publish의 미리보기부터 한다.\n`);
  return 0;
}

async function runWeeklyWriter(config, args, io) {
  const outputDir = config.env.outputDir;
  fs.mkdirSync(outputDir, { recursive: true });
  const fd = fs.openSync(path.join(outputDir, ".weekly-draft.lock"), "a");
  try {
    // flock과 부모가 같은 열린 파일을 공유하므로 fd를 닫을 때까지 잠금이 유지된다.
    const lock = spawnSync("flock", ["-n", "-E", "75", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
    if (lock.error) throw lock.error;
    if (lock.status !== 0) return lock.status ?? 1;
    if (args.command === "start") return await runStart(config, args, io);
    if (args.command === "publish") return await runPublish(config, args, io);
    if (args.command === "auto") return await runAuto(config, args, io);
    if (args.command === "link") return await runLink(config, args, io);
    return runSeed(outputDir, args, io);
  } finally {
    fs.closeSync(fd);
  }
}

async function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError || error.code === "WEEKLY_DATE_INVALID") {
      io.stderr.write(`${error.message}\n${USAGE}\n`);
      return 64;
    }
    throw error;
  }
  try {
    const config = loadConfig();
    const outputDir = config.env.outputDir;
    if (["start", "publish", "seed", "auto", "link"].includes(args.command)) return await runWeeklyWriter(config, args, io);
    if (args.command === "status") return runStatus(outputDir, io);
    if (args.command === "eval-prepare") return runEvalPrepare(outputDir, args, io);
    if (args.command === "check") return runCheckCommand(outputDir, args, io);
    return runScore(outputDir, args, io);
  } catch (error) {
    io.stderr.write(`${error.code ? `[${error.code}] ` : ""}${error.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main };
