// 주간보고에 링크할 만한 문서 — 이 PC의 Claude 대화 기록에서 검토 구간에 게시한 아티팩트를 찾는다.
// 고르는 것은 작성자가 한다. 여기서는 읽기만 하고 아무것도 올리지 않는다.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { writeJsonAtomic } = require("./report-artifact");
const { linkedDocuments } = require("./weekly-draft-link-lines");
const store = require("./weekly-draft-store");

const PUBLISH_TOOLS = "(Artifact|mcp__claude-artifacts__(publish_files|publish_version|edit_version|create_from_type)|mcp__claude_ai_Claude_Docs__(batch|create|update))";
const PUBLISH_CALL = new RegExp(`"name":\\s*"${PUBLISH_TOOLS}"`);
const PUBLISH_NAME = new RegExp(`^${PUBLISH_TOOLS}$`);
const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]{10,}/;

// 다른 세션이 기록을 쓰고 지우는 중일 수 있다. 읽을 수 없는 폴더는 건너뛰고, 몇 곳인지는 아래 grep이 센다.
function transcriptFiles(folder, since) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) return transcriptFiles(file, since);
      return entry.name.endsWith(".jsonl") && fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs >= since.getTime() ? [file] : [];
    });
  } catch {
    return [];
  }
}

// 기록이 몇 GB라서 게시한 적이 있는 파일만 먼저 고른다. 자동 실행은 게시 전에 부르므로 끝나지 않는 검색은 끊는다.
function filesWithPublish(root, timeout) {
  const found = spawnSync("grep", ["-rlE", "--include=*.jsonl", `"name": ?"${PUBLISH_TOOLS}"`, root], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout });
  if (found.error) throw found.error;
  const lines = (text) => text.split("\n").filter(Boolean);
  return { published: new Set(lines(found.stdout)), unread: lines(found.stderr).length };
}

const contentText = (content) => (typeof content === "string" ? content : (content || []).map((part) => part?.text || "").join("\n"));

function publishedArtifact(call, text) {
  const url = text.match(ARTIFACT_URL)?.[0];
  if (!url) return null;
  if (call.name === "Artifact" && !/^Published /.test(text)) return null;   // 열기나 읽기는 게시가 아니다
  const field = (name) => {
    const quoted = text.match(new RegExp(`"${name}":\\s*("(?:[^"\\\\]|\\\\.)*")`))?.[1];
    try {
      return quoted && JSON.parse(quoted);
    } catch {
      return undefined;
    }
  };
  const title = field("title") || call.input.title || call.input.container?.create?.name || (call.input.file_path && path.basename(call.input.file_path));
  const read = field("read");
  return { url, title, shared: read === undefined ? undefined : read === "public" };   // 모르는 값은 공유하지 않은 것으로 본다
}

async function readTranscript(file, since, until, onPublish) {
  const calls = new Map();
  const lines = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    const isCall = PUBLISH_CALL.test(line);
    if (!isCall && !(calls.size && line.includes('"tool_result"'))) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;   // 쓰는 중인 마지막 줄은 끝나지 않았을 수 있다
    }
    const parts = Array.isArray(entry.message?.content) ? entry.message.content : [];
    for (const part of parts) {
      if (part.type === "tool_use" && PUBLISH_NAME.test(part.name)) calls.set(part.id, { name: part.name, input: part.input || {}, folder: path.basename(entry.cwd || "") });
      if (part.type !== "tool_result" || !calls.has(part.tool_use_id)) continue;
      const call = calls.get(part.tool_use_id);
      calls.delete(part.tool_use_id);
      const at = new Date(entry.timestamp);
      if (part.is_error || !(at >= since && at < until)) continue;
      const artifact = publishedArtifact(call, contentText(part.content));
      if (artifact) onPublish({ ...artifact, folder: call.folder, at });
    }
  }
}

async function findArtifacts({ root = path.join(os.homedir(), ".claude", "projects"), since, until, timeoutMs = 120_000 }) {
  const files = transcriptFiles(root, since);
  if (!files.length) return { scanned: 0, unread: 0, artifacts: [] };
  const { published, unread: skipped } = filesWithPublish(root, timeoutMs);
  let unread = skipped;
  const events = [];
  for (const file of files.filter((name) => published.has(name))) {
    try {
      await readTranscript(file, since, until, (event) => events.push(event));
    } catch {
      unread += 1;
    }
  }
  const byUrl = new Map();
  for (const event of events.sort((a, b) => a.at - b.at)) {
    const known = byUrl.get(event.url);
    byUrl.set(event.url, { url: event.url, title: event.title || known?.title, folder: event.folder || known?.folder || "", shared: event.shared ?? known?.shared });
  }
  return { scanned: files.length, unread, artifacts: [...byUrl.values()].map((a) => ({ ...a, title: a.title || "", shared: a.shared === true })) };
}

function readCandidates(outputDir, meetingDate) {
  try {
    return JSON.parse(fs.readFileSync(store.weekFile(outputDir, meetingDate, "linkCandidates"), "utf8")).items;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

// 건너뛴 회의의 보고서에 링크했던 문서. 이번 보고서에 함께 싣는 내용이므로 다시 고르게 한다.
function carriedDocuments(outputDir, meetingDate) {
  const { carried } = store.splitFinals(outputDir, meetingDate, store.firstMeeting(outputDir, meetingDate));
  return carried.flatMap((final) => linkedDocuments(fs.readFileSync(final.path, "utf8")).map((d) => ({ ...d, folder: `${final.meetingDate} 보고서` })));
}

// 메시지로 알린 번호가 나중에 다른 문서를 가리키지 않게, 새 문서는 끝에 붙인다.
async function updateCandidates(outputDir, meetingDate, options) {
  const { scanned, unread, artifacts } = await findArtifacts(options);
  const latest = new Map();
  // 같은 문서가 여러 번 나오면 새것을 쓴다. 지난 보고서는 최근 것부터 온다.
  for (const document of [...artifacts, ...carriedDocuments(outputDir, meetingDate)]) {
    if (!latest.has(document.url)) latest.set(document.url, document);
  }
  const items = readCandidates(outputDir, meetingDate).map((item) => ({ ...item, ...latest.get(item.url) }));
  for (const document of latest.values()) {
    if (!items.some((item) => item.url === document.url)) items.push({ number: items.length + 1, ...document });
  }
  writeJsonAtomic(store.weekFile(outputDir, meetingDate, "linkCandidates"), { items });
  return { scanned, unread, items };
}

function renderCandidates({ scanned, unread, items }) {
  const list = items.map((i) => `문서 ${i.number}. ${i.title || "제목 없음"} (${[i.folder, i.shared ? "" : "공유 안 함"].filter(Boolean).join(", ")})\n${i.url}`);
  if (!items.length) list.push(scanned ? `이번 구간에 게시한 아티팩트를 찾지 못했습니다(대화 기록 ${scanned}개 확인).` : "Claude 대화 기록을 읽지 못했습니다. 링크할 문서는 주소로 알려 주세요.");
  if (unread) list.push(`읽지 못한 대화 기록이 ${unread}곳 있어 빠진 문서가 있을 수 있습니다.`);
  return list.join("\n");
}

module.exports = { findArtifacts, readCandidates, updateCandidates, renderCandidates };
