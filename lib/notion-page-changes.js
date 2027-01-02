// 구간 전에 만든 Notion 페이지에 구간 안에 이어 쓰거나 고친 내용을 찾는다.
// 문단마다 만든 시각과 고친 시각이 있어, 이번 글과 옛 글을 문단 단위로 나눌 수 있다.
const notion = require("./collect-notion-api");
const { assertSafeCommitEvidence } = require("./collector");
const { blocksToMd } = require("./notion-blocks-to-md");
const { shorten } = require("./notion-briefing");

const { formatDateInTimeZone } = notion;
// 입력이 길면 제목 아래 줄이 빠질 수 있어, 기존 페이지라는 표시는 제목에 붙인다.
const EXISTING_MARK = "(기존 페이지에 추가)";
// 함께 실린 옛 줄의 끝에 붙인다. 글을 쓰는 쪽이 알아보고, 근거 점검은 이 줄을 이번 글로 치지 않는다.
const CARRIED_MARK = "(구간 전에 쓴 줄)";
const SOURCES = ["projects", "decisionLog", "knowledgeBase", "references"];
const MAX_SUMMARY_LINES = 3;
const MAX_TRIES = 4;
const REQUEST_MS = 20 * 1000;
const COLLECT_MS = 3 * 60 * 1000;   // 07:00 준비가 07:30 전송을 늦추지 않게 한다
const BODIES_MS = 10 * 60 * 1000;

const isHeading = (block) => block.type.startsWith("heading_");
const squash = (text) => String(text).replace(/\s+/g, " ").trim();
const plain = (richText) => squash((richText || []).map((part) => part.plain_text || "").join(""));
const ownText = (block) => (block.type === "table_row"
  ? squash((block.table_row?.cells || []).map(plain).join(" "))
  : plain(block[block.type]?.rich_text));

// 이번에 바뀌지 않았지만 안에 든 이번 글의 뜻을 알 수 있게 함께 싣는 윗줄이나 표 머리글이다.
// 줄바꿈이 있는 글도 한 줄로 만들어 표시 하나가 그 글 전체를 가리키게 한다.
function carried(block) {
  const text = ownText(block);
  if (!text) return { ...block, __context: true };
  const mark = (value) => [{ plain_text: `${value} ${CARRIED_MARK}`.trim() }];
  const data = block[block.type];
  const own = block.type === "table_row"
    ? { cells: data.cells.map((cell, i) => (i === data.cells.length - 1 ? mark(plain(cell)) : cell)) } : { rich_text: mark(text) };
  return { ...block, __context: true, [block.type]: { ...data, ...own } };
}

// start와 end를 모두 포함한다. 구간 뒤에 만든 블록은 어느 쪽에도 넣지 않는다.
function splitBlocks(blocks, start, end) {
  const from = Date.parse(start);
  const to = Date.parse(end);
  const inside = (time) => Date.parse(time) >= from && Date.parse(time) <= to;
  let changedAt = null;
  const changed = (block) => {
    const at = [block.last_edited_time, block.created_time].find(inside);
    if (at && (!changedAt || Date.parse(at) > Date.parse(changedAt))) changedAt = at;
    return Boolean(at);
  };

  function walk(list) {
    const sides = { changed: [], earlier: [] };
    for (const block of list) {
      if (Date.parse(block.created_time) > to) continue;
      const children = block.__children || [];
      // 표나 단처럼 글이 없는 틀은 안에 든 것이 바뀌었을 때만 바뀐 것으로 본다.
      const isNew = (!children.length || Array.isArray(block[block.type]?.rich_text)) && changed(block);
      const below = walk(children);
      const [header] = children;
      const withHeader = (rows, asHeader = (row) => row) => (block.type !== "table" || !rows.length || rows[0].source === header
        ? rows : [{ ...asHeader(header), source: header }, ...rows]);
      if (isNew || below.changed.length) {
        sides.changed.push({ ...(isNew ? block : carried(block)), source: block, __children: withHeader(below.changed, carried) });
      }
      if (!isNew || below.earlier.length) sides.earlier.push({ ...block, source: block, __children: withHeader(below.earlier) });
    }
    return sides;
  }
  const sides = walk(blocks);
  return { ...sides, changedAt };
}

const flat = (blocks) => blocks.flatMap((block) => [block, ...flat(block.__children || [])]);
const firstText = (flatBlocks) => flatBlocks.filter((block) => !block.__context && !isHeading(block)).map(ownText).find(Boolean) || "";

const DATED = /^(\d{4}-\d{2}-\d{2})(?:\s*~\s*[\d-]+)?\s*(.*)$/;
// 제목에서 날짜 뒤의 정해진 말과 구분 기호. "추가한 값"의 "추가"나 "-70 dBm"의 "-"는 내용이므로 남긴다.
const LABEL = /^(?:(?:보강|추가|정정|갱신|후속|이후 바뀜|바뀐 부분)(?:\s+\d+)?(?=$|[\s—–·:(]))?\s*(?:[—–·:]\s*|-\s+)?/;

// 이번에 쓴 날짜 제목마다 그 결과. 옛 토글이나 단 안에 더한 제목도 본다.
// 제목에 결과가 없으면 같은 틀 안에서 다음 날짜 제목 앞까지의 첫 글을 쓴다.
function datedResults(blocks) {
  const isDated = (block) => isHeading(block) && DATED.test(ownText(block));
  return blocks.flatMap((block, i) => {
    const inside = datedResults(block.__children || []);
    if (block.__context || !isDated(block)) return inside;
    const [, date, title] = ownText(block).match(DATED);
    const below = flat([...block.__children || [], ...blocks.slice(i + 1)]);
    const next = below.findIndex(isDated);
    const text = title.replace(LABEL, "").replace(/^\((.*)\)$/, "$1") || firstText(next < 0 ? below : below.slice(0, next));
    return [{ date, text }, ...inside];
  });
}

// 본문을 읽지 않는 보고에 쓸 글. 날짜 제목마다 한 줄이고 최신 것부터 적는다. 추가된 글이 없으면 빈 글이다.
function changeSummary(changed, changedAt) {
  const all = flat(changed);
  const entries = datedResults(changed).map((entry, at) => ({ ...entry, at })).filter(({ text }) => text);
  if (!entries.length) {
    const text = firstText(all) || all.filter((block) => isHeading(block) && !block.__context).map(ownText).find((t) => t && !DATED.test(t));
    if (text) entries.push({ date: formatDateInTimeZone(changedAt), at: 0, text });
  }
  return entries.sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at).slice(0, MAX_SUMMARY_LINES)
    .map(({ date, text }) => `${date} 추가: ${shorten(text)}`).join("\n");
}

// 호출 제한(429)이나 잠깐의 오류는 다시 부르되, 모두 합쳐 기다리는 시간을 정해 둔다.
function notionReader(apiKey, { totalMs = COLLECT_MS, fetchImpl = fetch, now = Date.now, wait = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const deadline = now() + totalMs;

  async function request(path, body) {
    for (let attempt = 1; ; attempt += 1) {
      const left = deadline - now();
      if (left <= 0) throw Object.assign(new Error("Notion updates were not read in time"), { code: "NOTION_UPDATES_LATE" });
      let pause = 1000 * 2 ** (attempt - 1);
      try {
        const response = await fetchImpl(`https://api.notion.com/v1/${path}`, {
          headers: notion.headers(apiKey), signal: AbortSignal.timeout(Math.min(REQUEST_MS, left)),
          ...(body && { method: "POST", body: JSON.stringify(body) }),
        });
        pause = Number(response.headers.get("retry-after")) * 1000 || pause;
        return await notion.readNotionJson(response);
      } catch (error) {
        // status가 없으면 연결 실패나 시간 초과다. 응답을 받다가 끊기면 status가 200인 JSON 오류로 온다.
        const lasting = error.status && error.status !== 429 && error.status < 500 && error.code !== "NOTION_JSON_INVALID";
        if (attempt === MAX_TRIES || lasting) throw error;
      }
      await wait(Math.min(pause, Math.max(0, deadline - now())));
    }
  }

  async function everyResult(ask) {
    const results = [];
    let cursor;
    do {
      const data = await ask(cursor);
      results.push(...(data.results || []));
      cursor = data.has_more ? data.next_cursor : undefined;
    } while (cursor);
    return results;
  }

  const editedSince = (databaseId, start) => everyResult((cursor) => request(`databases/${databaseId}/query`, {
    filter: { timestamp: "last_edited_time", last_edited_time: { on_or_after: start } }, page_size: 100, start_cursor: cursor,
  }));

  async function blocks(blockId, { subpages = false } = {}) {
    const list = await everyResult((cursor) => request(`blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`));
    for (const block of list) {
      if (block.has_children && (subpages || !block.type.startsWith("child_"))) block.__children = await blocks(block.id, { subpages });
    }
    return list;
  }

  return { editedSince, blocks, page: (pageId) => request(`pages/${pageId}`) };
}

// 오류 본문에는 비공개 내용이 있을 수 있어 상태와 코드만 쓴다.
function skipReason(error) {
  if (error.code === "COMMIT_BODY_CREDENTIAL_DETECTED") return "비밀값으로 보이는 글이 있다";
  if (error.code === "NOTION_UPDATES_LATE") return "제한 시간 안에 읽지 못했다";
  // 시간 초과 오류의 code는 숫자라 이름을 쓴다.
  const kind = typeof error.code === "string" ? error.code : error.name;
  return `읽지 못했다 (${error.status && kind !== "NOTION_JSON_INVALID" ? `HTTP ${error.status}` : kind})`;
}

function isSafe(text) {
  try { assertSafeCommitEvidence(text); return true; } catch { return false; }
}

// 지금 수집이 가져가지 않은 기존 페이지에서 이번 글만 모은다. 읽지 못한 것은 던지지 않고 skipped로 알린다.
async function collectPageUpdates(config, start, end, apiKey, { knownIds = new Set(), ...options } = {}) {
  const api = notionReader(apiKey, options);
  const { projectMapping, excludePatterns, reportMapping, reportSkipSet } = notion.reportSettings(config.sources.notion);
  const [firstDay, lastDay] = [start, end].map((time) => formatDateInTimeZone(time));
  // 결정은 지금 수집이 날짜 속성으로 고르므로 기존 페이지인지도 그 날짜로 가린다.
  const isExisting = (db, page) => {
    if (db !== "decisionLog") return Date.parse(page.created_time) < Date.parse(start);
    const day = notion.extractDate(page, notion.DATABASES.decisionLog.dateProperty).slice(0, 10);
    return !(day >= firstDay && day <= lastDay);
  };
  const items = [];
  const skipped = [];

  const found = [];
  for (const db of SOURCES) {
    try {
      for (const page of await api.editedSince(notion.DATABASES[db].id, start)) found.push({ db, page });
    } catch (error) {
      skipped.push({ db, reason: skipReason(error) });
    }
  }

  for (const { db, page } of found) {
    const title = squash(notion.extractTitle(page));
    const field = notion.extractReportField(page, reportMapping, reportSkipSet);
    if (!title || knownIds.has(page.id) || !isExisting(db, page) || notion.isExcluded(title, excludePatterns) || field?.skip) continue;
    try {
      const { changed, changedAt } = splitBlocks(await api.blocks(page.id), start, end);
      const summary = changeSummary(changed, changedAt);
      if (!summary) continue;
      const changedText = blocksToMd(changed).trim();
      assertSafeCommitEvidence(`${title}\n${changedText}`);
      let category = field?.category;
      if (!category) {
        const projects = new Map();
        for (const id of notion.extractRelationIds(page, "project")) projects.set(id, notion.extractTitle(await api.page(id)));
        category = notion.mapCategory(`${title} ${notion.resolveProjectText(page, projects)} ${summary}`, projectMapping) || undefined;
      }
      items.push({
        ...notion.baseNotionItem(page, db),
        timestamp: changedAt,
        date: formatDateInTimeZone(changedAt),
        title: `${title} ${EXISTING_MARK}`,
        summary,
        category,
        report: notion.extractSelect(page, "report") || undefined,
        tags: notion.extractMultiSelect(page, "tags"),
        existingPage: { createdAt: page.created_time, changedText },
      });
    } catch (error) {
      skipped.push({ db, pageId: page.id, ...(isSafe(title) && { title }), reason: skipReason(error) });
    }
  }
  console.log(`[notion-api] Existing pages: ${found.length} edited, ${items.length} items`);
  for (const { db, pageId, reason } of skipped) console.warn(`[notion-api] Existing page skipped: ${db} ${pageId || "(all)"} — ${reason}`);
  return { items, skipped };
}

// 자동 초안에 넘길 본문을 읽는다. 추가 조회 바로 뒤라 호출 제한에 걸리기 쉬워, 새 페이지도 다시 부르는 쪽으로 읽는다.
function bodyReader(apiKey, { start, end }, options) {
  const api = notionReader(apiKey, { totalMs: BODIES_MS, ...options });
  return {
    fetchPage: async (pageId) => blocksToMd(await api.blocks(pageId, { subpages: true })),
    fetchEarlier: async (pageId) => blocksToMd(splitBlocks(await api.blocks(pageId), start, end).earlier).trim(),
  };
}

module.exports = { EXISTING_MARK, CARRIED_MARK, splitBlocks, changeSummary, collectPageUpdates, bodyReader };
