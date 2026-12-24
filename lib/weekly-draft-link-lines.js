// 초안의 `- 자료: [제목](주소)` 줄 — 작성자가 고른 문서다. 보고 내용이 아니므로 점검과 근거 대조에서는 빼고 읽는다.
// 근거표의 줄 번호도 이 줄을 빼고 센다. 그래서 링크를 넣거나 빼도 근거표를 고칠 일이 없다.
const LINK_LINE = /^\s*- 자료: \[([^[\]]+)\]\((https?:\/\/[^\s()]+)\)\s*$/;
const ON_REQUEST = " · 요청 시 공유";

const isLinkLine = (line) => LINK_LINE.test(line);

function splitLinks(draft) {
  const plain = [];
  const links = [];
  for (const line of String(draft).split("\n")) {
    if (isLinkLine(line)) links.push({ after: plain.length, line });
    else plain.push(line);
  }
  return { text: plain.join("\n"), links };
}

function joinLinks(text, links) {
  const lines = text.split("\n");
  for (const { after, line } of [...links].reverse()) lines.splice(after, 0, line);
  return lines.join("\n");
}

const withoutLinks = (draft) => splitLinks(draft).text;

function linkedDocuments(draft) {
  return splitLinks(draft).links.map(({ line }) => {
    const [, label, url] = line.match(LINK_LINE);
    const shared = !label.endsWith(ON_REQUEST);
    return { title: shared ? label : label.slice(0, -ON_REQUEST.length), url, shared };
  });
}

const renderLink = (indent, { title, url, shared }) => `${indent}- 자료: [${title}${shared ? "" : ON_REQUEST}](${url})`;

module.exports = { isLinkLine, splitLinks, joinLinks, withoutLinks, linkedDocuments, renderLink };
