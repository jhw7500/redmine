// Redmine 프로젝트의 파일 탭에 올리기. 팀이 바로 보는 서버 쓰기이므로 작성자가 고른 파일에만 쓴다.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function codedError(code, message) {
  return Object.assign(new Error(message), { code });
}

// 같은 내용의 파일이 이미 있으면 다시 올리지 않는다. 응답을 못 받아 다시 실행해도 두 벌이 되지 않는다.
async function uploadProjectFile({ baseUrl, projectId, apiKey }, filePath) {
  const content = fs.readFileSync(filePath);
  const filename = path.basename(filePath);
  const digest = crypto.createHash("sha256").update(content).digest("hex");
  const filesPath = `/projects/${encodeURIComponent(projectId)}/files.json`;

  async function request(method, pathname, body, contentType = "application/json") {
    const response = await fetch(`${baseUrl}${pathname}`, { method, body, headers: { "X-Redmine-API-Key": apiKey, "Content-Type": contentType } });
    const text = await response.text();
    if (!response.ok) throw codedError("REDMINE_FILE_HTTP", `파일 탭 요청이 실패했다(${method} ${pathname.split("?")[0]}, HTTP ${response.status}).`);
    return text.trim() ? JSON.parse(text) : null;
  }
  const uploaded = async () => (await request("GET", filesPath)).files.find((file) => file.digest === digest);

  let file = await uploaded();
  const reused = Boolean(file);
  if (!file) {
    const { upload } = await request("POST", `/uploads.json?filename=${encodeURIComponent(filename)}`, content, "application/octet-stream");
    await request("POST", filesPath, JSON.stringify({ file: { token: upload.token, filename } }));
    file = await uploaded();
    if (!file) throw codedError("REDMINE_FILE_UNVERIFIED", `올린 파일이 목록에 보이지 않는다. 파일 탭을 직접 확인한다: ${baseUrl}/projects/${projectId}/files`);
  }
  return { url: `${baseUrl}/attachments/${file.id}`, reused };
}

module.exports = { uploadProjectFile };
