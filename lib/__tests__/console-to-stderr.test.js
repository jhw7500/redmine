const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

test("every test file keeps its console output out of the runner's stdout", () => {
  const missing = fs.readdirSync(__dirname).filter((name) => name.endsWith(".test.js")
    && !/^require\((["'])\.\/helpers\/console-to-stderr\1\);$/m.test(fs.readFileSync(path.join(__dirname, name), "utf8")));
  assert.deepEqual(missing, [], '이 파일들에 require("./helpers/console-to-stderr"); 를 넣는다. 이유는 그 파일에 있다.');
});

test("console output of a test file goes to stderr", () => {
  const code = `require(${JSON.stringify(path.join(__dirname, "helpers/console-to-stderr"))});
    for (const method of ["log", "info", "warn", "error", "dir"]) console[method](\`한글 \${method}\`);`;
  const { stdout, stderr } = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
  assert.equal(stdout, "");
  assert.equal(stderr.match(/한글/g).length, 5);
});
