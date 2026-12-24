// 수집 목록(repo-config.json)에 없는데 이번 구간에 커밋이 있는 저장소를 찾는다. 알리기만 하고 수집하지 않는다.
// 수집하는 저장소의 상위 폴더에 있는 것 가운데 origin이 GITHUB_OWNER의 GitHub 저장소인 것만 본다.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const GITHUB_ORIGIN = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;

function git(dir, args) {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 10000, maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status, out: result.status === 0 ? result.stdout.trim() : "" };
}

function childFolders(parent) {
  try {
    return fs.readdirSync(parent).map((name) => path.join(parent, name)).filter((dir) => fs.existsSync(path.join(dir, ".git")));
  } catch {
    return [];
  }
}

// commits가 null이면 git이 그 저장소를 읽지 못해 커밋이 있는지 모른다는 뜻이다.
function findUncollectedRepos(config, { start, end }) {
  const configured = Object.entries({ ...config.unavailableRepos, ...config.repos });
  const owner = config.env.githubOwner || "";
  const id = (repoOwner, name) => `${repoOwner}/${name}`.toLowerCase();
  const skip = new Set([
    ...configured.map(([name, repo]) => id(repo.githubOwner || owner, repo.githubRepo || name)),
    ...(config.env.uncollectedReposIgnore || []).map((name) => id(owner, name)),
  ]);
  // 브랜치, 원격 브랜치, 지금 체크아웃한 커밋만 본다. stash, 태그, 도구가 만든 refs(refs/codex 등)는 뺀다.
  const range = ["--exclude=refs/[!hr]*", "--all", "--no-merges", `--since=${start.toISOString()}`, `--until=${end.toISOString()}`, "--format=%H"];
  if (config.env.authorMatch) range.push(`--author=${config.env.authorMatch}`);

  const found = new Map();
  for (const dir of new Set(configured.map(([, repo]) => path.dirname(repo.path)).flatMap(childFolders))) {
    const origin = git(dir, ["remote", "get-url", "origin"]);
    // 2는 origin이 없다는 뜻이다. 다른 실패는 누구의 저장소인지 몰라 폴더 이름으로 알린다.
    const unreadable = origin.status !== 0 && origin.status !== 2;
    const [, repoOwner, name] = unreadable ? [null, owner, path.basename(dir)] : origin.out.match(GITHUB_ORIGIN) || [];
    if (!name || repoOwner.toLowerCase() !== owner.toLowerCase() || skip.has(id(repoOwner, name))) continue;
    const log = unreadable ? origin : git(dir, ["log", ...range]);
    const commits = log.status === 0 ? log.out.split("\n").filter(Boolean).length : null;
    // 같은 저장소를 여러 폴더에 받아 두었으면 한 번만 센다.
    const key = id(repoOwner, name);
    if (commits > (found.get(key)?.commits || 0) || (commits === null && !found.has(key))) found.set(key, { name, commits });
  }
  return [...found.values()].sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
}

module.exports = { findUncollectedRepos };
