const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { findUncollectedRepos } = require("../uncollected-repos");

const RANGE = { start: new Date("2026-12-15T21:00:00.000Z"), end: new Date("2026-12-22T20:59:59.999Z") };
const INSIDE = "2026-12-18T09:00:00+09:00";

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uncollected-repos-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "tester", GIT_AUTHOR_EMAIL: "tester@example.invalid", GIT_COMMITTER_NAME: "tester", GIT_COMMITTER_EMAIL: "tester@example.invalid" };
  const git = (dir, args, date = INSIDE) => execFileSync("git", ["-C", dir, ...args], { env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: "pipe" });
  const repo = (dir, origin, dates = [INSIDE]) => {
    const full = path.join(root, dir);
    fs.mkdirSync(full, { recursive: true });
    git(full, ["init", "-q", "-b", "main"]);
    if (origin) git(full, ["remote", "add", "origin", origin]);
    dates.forEach((date, i) => git(full, ["commit", "-q", "--allow-empty", "-m", `work ${i}`], date));
    return full;
  };
  const config = (repos, env = {}) => ({ repos, env: { githubOwner: "acme", authorMatch: "", uncollectedReposIgnore: [], ...env } });
  return { root, git, repo, config };
}

test("a sibling repository of the owner with commits in the range is reported with its commit count", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  w.repo("projects/new-tool", "https://github.com/acme/new-tool.git", [INSIDE, "2026-12-19T09:00:00+09:00"]);
  w.repo("projects/ssh-tool", "git@github.com:Acme/ssh-tool.git");
  assert.deepEqual(findUncollectedRepos(w.config({ camera: { path: camera } }), RANGE), [
    { name: "new-tool", commits: 2 }, { name: "ssh-tool", commits: 1 },
  ]);
});

test("the range bounds are inclusive at the start and end like the collection itself", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  w.repo("projects/edge", "https://github.com/acme/edge.git",
    ["2026-12-16T05:59:59+09:00", "2026-12-16T06:00:00+09:00", "2026-12-23T05:59:59+09:00", "2026-12-23T06:00:00+09:00"]);
  w.repo("projects/old", "https://github.com/acme/old.git", ["2026-12-01T09:00:00+09:00"]);
  assert.deepEqual(findUncollectedRepos(w.config({ camera: { path: camera } }), RANGE), [{ name: "edge", commits: 2 }]);
});

test("other owners, local clones, plain folders and collected repositories stay out", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  const driver = w.repo("projects/driver-checkout", "https://github.com/acme/driver-v2.git");
  w.repo("projects/camera-copy", "https://github.com/acme/camera.git");
  w.repo("projects/gone-copy", "https://github.com/acme/gone.git");
  w.repo("projects/vendor", "https://github.com/upstream/vendor.git");
  w.repo("projects/lookalike", "https://example.invalid/acme/lookalike.git");
  w.repo("projects/no-origin", null);
  w.repo("projects/local-clone", camera);
  fs.mkdirSync(path.join(w.root, "projects/notes"));
  fs.writeFileSync(path.join(w.root, "projects/file.txt"), "x");
  const config = { ...w.config({ camera: { path: camera }, driver: { path: driver, githubRepo: "driver-v2" } }),
    unavailableRepos: { gone: { path: path.join(w.root, "projects/gone") } } };
  assert.deepEqual(findUncollectedRepos(config, RANGE), []);
});

test("ignored names are skipped regardless of case, several clones count once and the busiest comes first", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  w.repo("projects/app", "https://github.com/acme/app.git");
  w.repo("projects/diary", "https://github.com/acme/Diary.git");
  w.repo("projects/tool", "https://github.com/acme/tool.git");
  w.repo("projects/tool-release", "https://github.com/ACME/Tool.git", [INSIDE, INSIDE, INSIDE]);
  const config = w.config({ camera: { path: camera } }, { uncollectedReposIgnore: ["diary"] });
  assert.deepEqual(findUncollectedRepos(config, RANGE), [{ name: "Tool", commits: 3 }, { name: "app", commits: 1 }]);
});

test("work on a branch that is not checked out counts and merge commits do not", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  const tool = w.repo("projects/tool", "https://github.com/acme/tool.git", ["2026-12-01T09:00:00+09:00"]);
  w.git(tool, ["checkout", "-q", "-b", "feature"]);
  w.git(tool, ["commit", "-q", "--allow-empty", "-m", "feature work"]);
  w.git(tool, ["checkout", "-q", "main"]);
  assert.deepEqual(findUncollectedRepos(w.config({ camera: { path: camera } }), RANGE), [{ name: "tool", commits: 1 }]);
  w.git(tool, ["merge", "-q", "--no-ff", "-m", "merge feature", "feature"]);
  assert.deepEqual(findUncollectedRepos(w.config({ camera: { path: camera } }), RANGE), [{ name: "tool", commits: 1 }]);
});

test("stashes and refs that tools keep do not count, but a commit on a detached HEAD does", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  const old = ["2026-12-01T09:00:00+09:00"];
  const stashed = w.repo("projects/stashed", "https://github.com/acme/stashed.git", old);
  fs.writeFileSync(path.join(stashed, "draft.txt"), "x");
  w.git(stashed, ["stash", "-u"]);
  const kept = w.repo("projects/kept", "https://github.com/acme/kept.git", old);
  w.git(kept, ["checkout", "-q", "--detach"]);
  w.git(kept, ["commit", "-q", "--allow-empty", "-m", "snapshot"]);
  w.git(kept, ["update-ref", "refs/codex/snapshot", "HEAD"]);
  w.git(kept, ["checkout", "-q", "main"]);
  const detached = w.repo("projects/detached", "https://github.com/acme/detached.git", old);
  w.git(detached, ["checkout", "-q", "--detach"]);
  w.git(detached, ["commit", "-q", "--allow-empty", "-m", "work"]);
  w.repo("projects/empty", "https://github.com/acme/empty.git", []);
  assert.deepEqual(findUncollectedRepos(w.config({ camera: { path: camera } }), RANGE), [{ name: "detached", commits: 1 }]);
});

test("the author filter of the collection applies and a repository without a readable origin is named", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  w.repo("projects/tool", "https://github.com/acme/tool.git");
  fs.mkdirSync(path.join(w.root, "projects/broken"));
  fs.writeFileSync(path.join(w.root, "projects/broken/.git"), "gitdir: /nonexistent\n");
  const repos = { camera: { path: camera }, lost: { path: "/nonexistent/place/lost" } };
  assert.deepEqual(findUncollectedRepos(w.config(repos, { authorMatch: "tester" }), RANGE), [{ name: "tool", commits: 1 }, { name: "broken", commits: null }]);
  assert.deepEqual(findUncollectedRepos(w.config(repos, { authorMatch: "someone-else", uncollectedReposIgnore: ["broken"] }), RANGE), []);
});

test("a repository whose history cannot be read is named instead of passing as unchanged", (t) => {
  const w = workspace(t);
  const camera = w.repo("projects/camera", "https://github.com/acme/camera.git");
  const tool = w.repo("projects/tool", "https://github.com/acme/tool.git");
  fs.rmSync(path.join(tool, ".git/objects"), { recursive: true });
  fs.mkdirSync(path.join(tool, ".git/objects"));
  assert.deepEqual(findUncollectedRepos(w.config({ camera: { path: camera } }), RANGE), [{ name: "tool", commits: null }]);
  w.repo("projects/tool-copy", "https://github.com/acme/tool.git");
  assert.deepEqual(findUncollectedRepos(w.config({ camera: { path: camera } }), RANGE), [{ name: "tool", commits: 1 }]);
});

test("a configuration without repositories or owner reports nothing", () => {
  assert.deepEqual(findUncollectedRepos({ env: {} }, RANGE), []);
});
