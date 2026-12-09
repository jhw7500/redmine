// 테스트용 가짜 위키 서버 — 127.0.0.1의 빈 포트에서만 듣는다.
const http = require("node:http");

async function startWikiServer(t, pageText) {
  let putPayload = null;
  let currentText = pageText;
  let currentVersion = 1;
  let currentUpdatedOn = "2026-12-15T05:00:00Z";
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      requests.push(request.method);
      response.setHeader("Content-Type", "application/json");
      if (request.method === "PUT") {
        putPayload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        currentText = putPayload.wiki_page.text;
        currentVersion += 1;
        currentUpdatedOn = "2026-12-15T05:05:00Z";
      }
      response.end(JSON.stringify({ wiki_page: { text: currentText, version: currentVersion, updated_on: currentUpdatedOn } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    getPutPayload: () => putPayload,
    getRequests: () => [...requests],
    setPage({ text, version, updatedOn = currentUpdatedOn }) {
      currentText = text;
      currentVersion = version;
      currentUpdatedOn = updatedOn;
    },
  };
}

module.exports = { startWikiServer };
