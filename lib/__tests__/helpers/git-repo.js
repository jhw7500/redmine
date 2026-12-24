const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

// 커밋 하나가 든 저장소를 만든다. 이 PC의 git 설정과 원격에 닿지 않는다.
function gitRepo(dir, origin, date) {
  const env = {
    PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
    GIT_AUTHOR_NAME: "tester", GIT_AUTHOR_EMAIL: "tester@example.invalid", GIT_COMMITTER_NAME: "tester", GIT_COMMITTER_EMAIL: "tester@example.invalid",
  };
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env, stdio: "pipe" });
  fs.mkdirSync(dir, { recursive: true });
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  git("commit", "-q", "--allow-empty", "-m", "work");
  return dir;
}

module.exports = { gitRepo };
