// 수집 목록(repo-config.json)에 없는데 이번 구간에 커밋이 있는 저장소를 찾는다. 알리기만 하고 수집하지 않는다.
// 수집하는 저장소의 상위 폴더에 있는 것 가운데 origin이 GITHUB_OWNER의 GitHub 저장소인 것만 본다.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const GITHUB_ORIGIN = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;

function git(dir, args) {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 10000, maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? result.stdout.trim() : null;
}

function childFolders(parent) {
  try {
    return fs.readdirSync(parent).map((name) => path.join(parent, name)).filter((dir) => fs.existsSync(path.join(dir, ".git")));
  } catch {
    return [];
  }
}

function findUncollectedRepos(config, { start, end }) {
  const configured = Object.entries({ ...config.unavailableRepos, ...config.repos });
  const owner = config.env.githubOwner || "";
  const id = (repoOwner, name) => `${repoOwner}/${name}`.toLowerCase();
  const skip = new Set([
    ...configured.map(([name, repo]) => id(repo.githubOwner || owner, repo.githubRepo || name)),
    ...(config.env.uncollectedReposIgnore || []).map((name) => id(owner, name)),
  ]);
  const range = ["--all", "--no-merges", `--since=${start.toISOString()}`, `--until=${end.toISOString()}`, "--format=%H"];
  if (config.env.authorMatch) range.push(`--author=${config.env.authorMatch}`);

  const found = new Map();
  for (const dir of new Set(configured.map(([, repo]) => path.dirname(repo.path)).flatMap(childFolders))) {
    const [, repoOwner, name] = (git(dir, ["remote", "get-url", "origin"]) || "").match(GITHUB_ORIGIN) || [];
    if (!name || repoOwner.toLowerCase() !== owner.toLowerCase() || skip.has(id(repoOwner, name))) continue;
    const log = git(dir, ["log", ...range]);
    if (log === null) console.warn(`[start] 수집 목록에 없는 저장소의 커밋을 읽지 못했다: ${dir}`);
    const commits = (log || "").split("\n").filter(Boolean).length;
    // 같은 저장소를 여러 폴더에 받아 두었으면 한 번만 센다.
    const key = id(repoOwner, name);
    if (commits > (found.get(key)?.commits || 0)) found.set(key, { name, commits });
  }
  return [...found.values()].sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
}

module.exports = { findUncollectedRepos };
