// 작성자가 고른 문서를 초안의 줄 아래에 링크한다. 위키에는 쓰지 않는다. 다시 올리는 것은 승인 게시가 한다.
const fs = require("node:fs");
const path = require("node:path");
const { redactPersonalGitHubUrls } = require("./publisher");
const { uploadProjectFile } = require("./redmine-files");
const { writeTextAtomic } = require("./report-artifact");
const { safeReferenceUrl } = require("./report-references");
const { readCandidates } = require("./weekly-draft-link-candidates");
const { splitLinks, joinLinks, linkedDocuments, renderLink } = require("./weekly-draft-link-lines");
const { stripAstralChars } = require("./text-normalization");
const { bodyLines } = require("./weekly-draft-numbers");
const store = require("./weekly-draft-store");

const MAX_TITLE = 80;

function codedError(code, message) {
  return Object.assign(new Error(message), { code });
}

function resolveTarget(outputDir, meetingDate, target) {
  if (/^\d+$/.test(target)) {
    const found = readCandidates(outputDir, meetingDate).find((item) => item.number === Number(target));
    if (!found) throw codedError("WEEKLY_LINK_TARGET", `문서 ${target}이 후보 목록에 없다. link ${meetingDate}로 목록을 본다.`);
    return found;
  }
  if (/^https?:\/\//i.test(target)) return { url: target };
  const file = path.resolve(target);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw codedError("WEEKLY_LINK_TARGET", `링크할 파일이 없다: ${file}`);
  return { file, title: path.basename(file) };
}

function checkedTitle(env, value) {
  // 게시할 때 지워지는 글자를 먼저 지운다. 제목이 빈 링크가 위키에 남지 않게 한다.
  const title = redactPersonalGitHubUrls(stripAstralChars(String(value || "")), env.githubOwner).replace(/[\p{Cc}[\]<>`*\\!@]/gu, " ").replace(/\s+/g, " ").trim();
  if (!title) throw codedError("WEEKLY_LINK_TITLE", "링크에 쓸 제목이 없다. --title로 준다.");
  return [...title].slice(0, MAX_TITLE).join("");
}

function checkedUrl(env, value) {
  // 우리 Redmine은 사내 http 주소를 쓴다. 그 밖에는 주소에 비밀값이 섞이지 않는 https 고정 주소만 받는다.
  let url;
  try {
    url = value.startsWith(`${env.baseUrl}/`) ? safeReferenceUrl(value.replace(/^http:/, "https:")).replace(/^https:/, env.baseUrl.match(/^\w+:/)[0]) : safeReferenceUrl(value);
  } catch {
    throw codedError("WEEKLY_LINK_URL", "링크할 수 없는 주소다. ?가 붙지 않은 https 주소를 준다.");
  }
  if (redactPersonalGitHubUrls(url, env.githubOwner) !== url) throw codedError("WEEKLY_LINK_URL", "개인 GitHub 주소는 게시할 때 지워진다. 파일로 올리거나 다른 주소를 준다.");
  return url;
}

async function linkDocument(config, meetingDate, { target, under, title, shared = false }) {
  const { env } = config;
  const draftPath = store.weekFile(env.outputDir, meetingDate, "draft");
  if (!fs.existsSync(draftPath)) throw codedError("WEEKLY_DRAFT_MISSING", `${meetingDate}의 draft.md가 없다: ${draftPath}`);
  const draft = fs.readFileSync(draftPath, "utf8");
  // 줄 번호는 근거표, 점검 결과와 같이 문서 링크를 빼고 센다.
  const { text, links } = splitLinks(draft);
  const lines = text.split("\n");
  const parent = lines[under - 1];
  const notesAt = lines.indexOf("**발표노트(상세)**");   // 이 블록은 게시할 때 새로 만들어져 링크가 다른 항목에 붙는다
  if (!bodyLines(text).some(({ lineNumber }) => lineNumber === under) || !/^\s*- /.test(parent) || (notesAt >= 0 && under > notesAt)) {
    throw codedError("WEEKLY_LINK_LINE", `draft.md ${under}행은 문서를 붙일 목록 줄이 아니다.`);
  }

  const chosen = resolveTarget(env.outputDir, meetingDate, target);
  const document = { title: checkedTitle(env, title || chosen.title), shared: shared || chosen.shared === true };
  if (chosen.file) {
    const { url, reused } = await uploadProjectFile(env, chosen.file);
    Object.assign(document, { url, shared: true, reused });
  } else {
    document.url = checkedUrl(env, chosen.url);
  }
  if (linkedDocuments(draft).some(({ url }) => url === document.url)) throw codedError("WEEKLY_LINK_EXISTS", `이미 초안에 링크한 문서다: ${document.url}`);

  // 올리는 동안 초안이 바뀌었으면 그 글을 덮어쓰지 않는다. 올라간 파일은 다시 실행할 때 그대로 쓴다.
  if (fs.readFileSync(draftPath, "utf8") !== draft) throw codedError("WEEKLY_LINK_DRAFT_CHANGED", "링크를 넣는 동안 draft.md가 바뀌어 쓰지 않았다. 줄 번호를 확인하고 다시 실행한다.");
  const line = renderLink(`${parent.match(/^\s*/)[0]}  `, document);
  const at = links.filter((link) => link.after <= under).length;
  writeTextAtomic(draftPath, joinLinks(text, [...links.slice(0, at), { after: under, line }, ...links.slice(at)]));
  return { parent, line, reused: document.reused };
}

module.exports = { linkDocument };
