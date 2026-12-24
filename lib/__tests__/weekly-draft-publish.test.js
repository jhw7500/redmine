const { test } = require("node:test");
require("./helpers/console-to-stderr");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../weekly-draft-store");
const { publishApproved } = require("../weekly-draft-publish");
const { prepareDraftFormat } = require("../weekly-draft-publish-format");

const HEADER = '#### <span style="color:blue">조현우</span>';
const DRAFT = `${HEADER}\n\n- PIM\n  - 새 초안 내용 1.5\n`;
const DRAFT_WITH_NOTE = DRAFT.replace("1.5", "1.5 (수치 확인 필요)");
const SEALED = JSON.stringify({ status: "sealed", contentHash: "hash-1", presentationCandidates: [] });
function setup(t, draft = DRAFT, snapshot = SEALED) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-draft-publish-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  fs.mkdirSync(store.weekDir(out, "2026-12-16"), { recursive: true });
  if (draft !== null) fs.writeFileSync(store.weekFile(out, "2026-12-16", "draft"), draft);
  if (snapshot !== null) fs.writeFileSync(store.weekFile(out, "2026-12-16", "snapshot"), snapshot);
  const calls = [];
  const config = { env: { outputDir: out, autoApprove: false, sectionHeader: HEADER, wikiUrl: "http://example.invalid/projects/p/wiki/OTHER_PAGE" } };
  return { out, calls, config };
}
const now = () => new Date("2026-12-15T08:31:00.000Z");

test("publishApproved refuses when AUTO_APPROVE is on, before calling update", async (t) => {
  const s = setup(t);
  s.config.env.autoApprove = true;
  await assert.rejects(publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); } }), { code: "WEEKLY_PUBLISH_AUTO_APPROVE" });
  assert.equal(s.calls.length, 0);
});

test("publishApproved refuses a missing or empty draft before calling update", async (t) => {
  for (const draft of [null, `${HEADER}\n\n`]) {
    const s = setup(t, draft);
    await assert.rejects(publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); } }), { code: "WEEKLY_DRAFT_MISSING" });
    assert.equal(s.calls.length, 0);
  }
});

test("publishApproved hands update only the draft and the provider, and takes the page from the meeting date", async (t) => {
  const s = setup(t);
  const update = async (config, date, options) => { s.calls.push({ config, date, options }); return undefined; };
  assert.deepEqual(await publishApproved(s.config, "2026-12-16", { provider: "codex", update, now }), { status: "not_published" });
  const call = s.calls[0];
  assert.deepEqual(Object.keys(call.options).sort(), ["assertReady", "draftContent", "generationProvider", "loadNoteRefs", "onApproved", "onPreview", "reviewBlock", "showNotePreview"]);
  assert.equal(call.options.draftContent, DRAFT_WITH_NOTE);
  assert.equal(call.options.generationProvider, "codex");
  assert.equal(call.config.env.wikiUrl, "");
  assert.equal(call.config.env.outputPath, store.weekFile(s.out, "2026-12-16", "draft"));
  assert.equal(s.config.env.wikiUrl, "http://example.invalid/projects/p/wiki/OTHER_PAGE");   // 받은 config는 바꾸지 않는다
  assert.equal(call.date.getFullYear() * 10000 + (call.date.getMonth() + 1) * 100 + call.date.getDate(), 20261216);
  assert.equal(fs.existsSync(store.weekFile(s.out, "2026-12-16", "final")), false);
  assert.equal(store.readRecord(s.out, "2026-12-16"), null);
});

test("a publication is archived next to the draft and shown in the index", async (t) => {
  const s = setup(t);
  const finalSection = `${HEADER}\n\n- PIM\n  - 새 초안 내용 1.5\n\n*작성: Claude Code 2026-12-15 17:31 | 승인: hwjo 2026-12-15 17:31*\n\n---`;
  const update = async () => ({ changed: true, finalSection, remote: { version: 18 } });
  const result = await publishApproved(s.config, "2026-12-16", { update, createPresentationNoteFlow: fakeFlow([]), now });
  const finalPath = store.weekFile(s.out, "2026-12-16", "final");
  assert.deepEqual(result, { status: "published", changed: true, wikiVersion: 18, finalPath });
  assert.equal(fs.readFileSync(finalPath, "utf8"), finalSection + "\n");
  const record = store.readRecord(s.out, "2026-12-16");
  assert.deepEqual([record.status, record.publishedAt, record.wikiVersion, record.provider, record.finalLines],
    ["published", "2026-12-15T08:31:00.000Z", 18, "claude", 2]);
  assert.match(fs.readFileSync(path.join(s.out, "weekly", "INDEX.md"), "utf8"), /\| 2026-12-16 \| 게시 \| - \| - \| 2026-12-15 17:31 \| 18 \| 2 \|/);
});

const SIGNATURE_LINE = "*작성: Claude Code 2026-12-15 10:00 | 승인: 없음*";
test("publishApproved identifies missing header configuration before calling update", async (t) => {
  const s = setup(t);
  for (const header of [undefined, "", "  "]) {
    s.config.env.sectionHeader = header;
    await assert.rejects(publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); } }),
      { code: "WEEKLY_DRAFT_HEADER", message: /sectionHeader 설정/ });
  }
  assert.equal(s.calls.length, 0);
});

test("prepareDraftFormat adds one configured header and preserves all prose", () => {
  const prose = "지어낸 머리말 한 줄\n- 항목\n  - 내용 1.5";
  assert.equal(prepareDraftFormat(HEADER, prose, "draft.md"), `${HEADER}\n\n${prose}\n`);
  assert.equal(prepareDraftFormat(HEADER, `${HEADER}\n\n- 항목\n${HEADER}\n  - 내용 1.5\n`, "draft.md"),
    `${HEADER}\n\n- 항목\n  - 내용 1.5\n`);
});

test("publishApproved refuses an embedded foreign blue section without changing the draft", async (t) => {
  const draft = DRAFT + '- 잘못 합쳐진 줄 #### <span style="color:blue">다른 섹션</span>\n- 보존하면 안 되는 항목\n';
  const s = setup(t, draft);
  await assert.rejects(publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); } }),
    { code: "WEEKLY_DRAFT_HEADER", message: /본문과 합쳐졌거나 다른 사람의 파란 머리줄/ });
  assert.equal(s.calls.length, 0);
  assert.equal(fs.readFileSync(store.weekFile(s.out, "2026-12-16", "draft"), "utf8"), draft);
});

test("prepareDraftFormat removes old signatures and trailing separators without losing body text", () => {
  const draft = `${HEADER}\n\n- 앞 항목\n  ${SIGNATURE_LINE}\n서명 뒤의 일반 문장\n  - 뒤 항목 1.5\n\n---\n\n`;
  assert.equal(prepareDraftFormat(HEADER, draft, "draft.md"), `${HEADER}\n\n- 앞 항목\n서명 뒤의 일반 문장\n  - 뒤 항목 1.5\n`);
});

test("prepareDraftFormat preserves old review items under a plain heading", () => {
  const draft = `${HEADER}\n\n- 본문 1.5\n\n**검토 필요(자동)**\n- 확인 대상 2\n`;
  const prepared = prepareDraftFormat(HEADER, draft, "draft.md");
  assert.equal(prepared, `${HEADER}\n\n- 본문 1.5\n\n**이전 검토 항목**\n- 확인 대상 2\n`);
  assert.doesNotMatch(prepared, /검토 필요\(자동\)/);
});

test("publishApproved keeps old review items and appends current numeric findings separately", async (t) => {
  const s = setup(t, `${HEADER}\n\n- 본문 12.5초\n\n**검토 필요(자동)**\n- 이전 확인 대상\n`);
  const calls = [];
  await publishApproved(s.config, "2026-12-16", {
    update: async (_config, _date, options) => { calls.push(options); },
    createPresentationNoteFlow: fakeFlow([]),
    now,
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].draftContent, /\*\*이전 검토 항목\*\*\n- 이전 확인 대상/);
  assert.match(calls[0].reviewBlock, /초안 L3 수치 12\.5: 근거표에서 확인되지 않음/);
  assert.doesNotMatch(calls[0].draftContent, /검토 필요\(자동\)/);
});

// ---- 기존 게시 경로의 관문 (F12 open-status, F13 발표노트, F14 로컬 기록 실패) ----
const UNDATED = `${HEADER}\n\n- PIM\n  - 샘플 도구 고정 버그 미해결\n`;
const DATED = `${HEADER}\n\n- PIM\n  - 샘플 도구 고정 버그 (2026-12-09 기준 미해결)\n`;
const fakeFlow = (log, extra = {}) => () => ({
  loadNoteRefs: extra.loadNoteRefs === undefined ? async () => [] : extra.loadNoteRefs,
  showNotePreview: () => {},
  markWriteEvidence: (error) => { log.push("mark"); return extra.mark ? extra.mark(error) : error; },
  closeCompleted: async () => { log.push("close"); },
});
const PUBLISHED = { changed: true, finalSection: `${HEADER}\n\n- PIM\n  - x 1.5\n\n---`, remote: { version: 3 } };

test("F12: an undated open-status line is moved to the review block before update", async (t) => {
  const s = setup(t, UNDATED);
  await publishApproved(s.config, "2026-12-16", { update: async (_c, _d, options) => { s.calls.push(options); }, createPresentationNoteFlow: fakeFlow([]), now });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].draftContent.includes("미해결"), false);
  assert.match(s.calls[0].reviewBlock, /작성 초안 표현.*샘플 도구 고정 버그 미해결.*현재 상태 확인 필요/);
});

test("F12: a dated open-status line reaches update", async (t) => {
  const s = setup(t, DATED);
  await publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); }, createPresentationNoteFlow: fakeFlow([]), now });
  assert.equal(s.calls.length, 1);
});

test("F12: the assertReady handed to update still rejects newly introduced undated status", async (t) => {
  const s = setup(t, DATED);
  let handed;
  await publishApproved(s.config, "2026-12-16", { update: async (c, d, o) => { handed = o.assertReady; }, createPresentationNoteFlow: fakeFlow([]), now });
  assert.equal(typeof handed, "function");
  handed(DATED);
  assert.throws(() => handed(UNDATED), { code: "WEEKLY_PUBLISH_NOT_READY" });
});

test("F13: update gets the flow's loadNoteRefs, and closeCompleted runs only after a published result", async (t) => {
  const s = setup(t, DRAFT, JSON.stringify({ status: "sealed", contentHash: "h", presentationCandidates: [{ title: "샘플 노트" }] }));
  const loadNoteRefs = async () => [];
  let seen;
  let flowArgs;
  const log = [];
  const factory = (args) => { flowArgs = args; return fakeFlow(log, { loadNoteRefs })(); };
  await publishApproved(s.config, "2026-12-16", { update: async (c, d, o) => { seen = o.loadNoteRefs; return undefined; }, createPresentationNoteFlow: factory, now });
  assert.equal(seen, loadNoteRefs);
  assert.equal(flowArgs.reportContent, DRAFT_WITH_NOTE);
  assert.equal(flowArgs.snapshot.presentationCandidates.length, 1);
  assert.equal(log.includes("close"), false);
  await publishApproved(s.config, "2026-12-16", { update: async () => PUBLISHED, createPresentationNoteFlow: factory, now });
  assert.equal(log.filter((x) => x === "close").length, 1);
});

test("F14: a corrupt record.json fails before update", async (t) => {
  const s = setup(t);
  fs.writeFileSync(store.weekFile(s.out, "2026-12-16", "record"), "{");
  await assert.rejects(publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); }, createPresentationNoteFlow: fakeFlow([]), now }), { code: "WEEKLY_RECORD_INVALID" });
  assert.equal(s.calls.length, 0);
});

test("F14: an error that may follow a wiki write becomes WEEKLY_PUBLISH_UNVERIFIED with no final.md or record", async (t) => {
  const cases = [
    [() => Object.assign(new Error("검증 실패"), { code: "X_VERIFY", serverState: "written_unverified" }), {}],
    [() => Object.assign(new Error("PUT 뒤 실패"), { code: "X_PUT", wikiWriteAttempted: true }), {}],
    [() => Object.assign(new Error("노트 뒤 실패"), { code: "X_NOTE" }), { mark: (e) => Object.assign(e, { serverState: "written_unverified" }) }],
  ];
  for (const [make, extra] of cases) {
    const s = setup(t);
    const original = make();
    const log = [];
    const error = await publishApproved(s.config, "2026-12-16", { update: async () => { throw original; }, createPresentationNoteFlow: fakeFlow(log, extra), now }).then(() => null, (e) => e);
    assert.ok(error);
    assert.equal(error.code, "WEEKLY_PUBLISH_UNVERIFIED");
    assert.equal(error.cause, original);
    assert.match(error.message, new RegExp(original.code));
    assert.equal(fs.existsSync(store.weekFile(s.out, "2026-12-16", "final")), false);
    assert.equal(store.readRecord(s.out, "2026-12-16"), null);
    assert.equal(log.includes("close"), false);
  }
});

test("a section that changed after the notes were registered is not reported as an uncertain wiki write", async (t) => {
  const s = setup(t);
  const changed = Object.assign(new Error("section changed"), { code: "PUBLISH_SECTION_CHANGED" });
  await assert.rejects(publishApproved(s.config, "2026-12-16", {
    update: async () => { throw changed; },
    createPresentationNoteFlow: fakeFlow([], { mark: (error) => Object.assign(error, { serverState: "written_unverified" }) }), now,
  }), { code: "PUBLISH_SECTION_CHANGED" });
  assert.equal(fs.existsSync(store.weekFile(s.out, "2026-12-16", "final")), false);
});

test("the author at a terminal answers the preview on screen, so no number is asked for", async (t) => {
  for (const [options, accepted] of [[{ interactive: true }, true], [{ interactive: false }, false], [{ interactive: true, preview: "0123456789ab" }, false]]) {
    const s = setup(t);
    let approved = false;
    const update = async (_config, _date, { onPreview, onApproved }) => {
      onPreview({ currentSection: "a", preview: "b" });
      onApproved();
      approved = true;
    };
    const run = publishApproved(s.config, "2026-12-16", { update, now, ...options });
    if (accepted) await run;
    else await assert.rejects(run, { code: "WEEKLY_PREVIEW_STALE" });
    assert.equal(approved, accepted);
  }
});

test("F14: any other update error is rethrown unchanged", async (t) => {
  const s = setup(t);
  const original = Object.assign(new Error("쓰기 전 실패"), { code: "X_BEFORE" });
  const error = await publishApproved(s.config, "2026-12-16", { update: async () => { throw original; }, createPresentationNoteFlow: fakeFlow([]), now }).then(() => null, (e) => e);
  assert.equal(error, original);
});

test("a missing, unreadable or unsealed snapshot refuses before update", async (t) => {
  for (const [snapshot, code] of [[null, "WEEKLY_SNAPSHOT_MISSING"], ["{", "WEEKLY_SNAPSHOT_INVALID"], ["[]", "WEEKLY_SNAPSHOT_INVALID"], ['{"status":"partial"}', "WEEKLY_SNAPSHOT_NOT_SEALED"]]) {
    const s = setup(t, DRAFT, snapshot);
    const error = await publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); }, createPresentationNoteFlow: fakeFlow([]), now }).then(() => null, (e) => e);
    assert.ok(error, code);
    assert.equal(error.code, code);
    if (code === "WEEKLY_SNAPSHOT_INVALID" && snapshot === "{") assert.ok(error.cause);
    assert.equal(s.calls.length, 0);
  }
});

// ---- 막는 경고(warning)도 기존 게시 경로처럼 막는다 ----
const SYMBOL_DRAFT = `${HEADER}\n\n- PIM\n  - \`sample.symbol\` 설정 오류 (2026-12-09 기준 미해결)\n`;
function withResolutionEvidence(s) {
  s.config.repos = { sample: { path: "/invented/repo" } };
  s.config.openIssueVerifierOptions = {
    runGit: (_path, args) => (args.includes("-S")
      ? { ok: true, stdout: "abc1234\tchore: 샘플 정리\n", error: null }
      : { ok: true, stdout: "", error: null }),
  };
}

test("an allowed source warning is logged before update without an override", async (t) => {
  const s = setup(t);
  t.mock.method(require("../fact-validator"), "validateNonFactRules", () => ({
    issues: ["N0001", "N0002"].map((id) => ({ severity: "warning", code: "missing_source_id", id })),
  }));
  const warn = t.mock.method(console, "warn", () => {});
  const update = async () => {
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /WARNING\(missing_source_id×2\)/);
    s.calls.push(1);
  };
  await publishApproved(s.config, "2026-12-16", { update, createPresentationNoteFlow: fakeFlow([]), now });
  assert.equal(s.calls.length, 1);
});

test("a possibly resolved open status moves to the review block before update", async (t) => {
  const s = setup(t, SYMBOL_DRAFT);
  withResolutionEvidence(s);
  await publishApproved(s.config, "2026-12-16", { update: async (_c, _d, options) => { s.calls.push(options); }, createPresentationNoteFlow: fakeFlow([]), now });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].draftContent.includes("미해결"), false);
  assert.match(s.calls[0].reviewBlock, /작성 초안 표현.*sample\.symbol.*현재 상태 확인 필요/);
});

test("a blocking warning continues when validationOverride is true or validationMode is warn", async (t) => {
  for (const env of [{ validationOverride: true }, { validationMode: "warn" }]) {
    const s = setup(t, SYMBOL_DRAFT);
    withResolutionEvidence(s);
    Object.assign(s.config.env, env);
    await publishApproved(s.config, "2026-12-16", { update: async () => { s.calls.push(1); }, createPresentationNoteFlow: fakeFlow([]), now });
    assert.equal(s.calls.length, 1, JSON.stringify(env));
  }
});

test("a record write failure preserves the final section and reports the original cause", async (t) => {
  const s = setup(t);
  const cause = Object.assign(new Error("disk full"), { code: "ENOSPC" });
  t.mock.method(store, "updateRecord", () => { throw cause; });
  const log = [];
  await assert.rejects(publishApproved(s.config, "2026-12-16", {
    update: async () => ({ ...PUBLISHED, changed: false }), createPresentationNoteFlow: fakeFlow(log), now,
  }), error => {
    assert.equal(error.code, "WEEKLY_PUBLISH_ARCHIVE_FAILED");
    assert.equal(error.cause, cause);
    assert.match(error.message, /위키 버전 3.*record\.json/);
    return true;
  });
  assert.equal(fs.readFileSync(store.weekFile(s.out, "2026-12-16", "final"), "utf8"), PUBLISHED.finalSection + "\n");
  assert.deepEqual(log, []);
});

test("an unreviewed publication asks update for an empty section and is recorded as not approved", async (t) => {
  const s = setup(t);
  const finalSection = `${HEADER}\n\n- PIM\n\n*작성: Claude Code 2026-12-15 17:31 | 승인: 없음*\n\n---`;
  const update = async (config, date, options) => { s.calls.push({ config, options }); return { changed: true, finalSection, remote: { version: 3 } }; };
  const result = await publishApproved(s.config, "2026-12-16", { update, now, unreviewed: true });
  assert.equal(result.status, "published");
  const [{ config, options }] = s.calls;
  assert.deepEqual([config.env.autoApprove, options.emptySectionOnly, options.wikiComment], [true, true, "초안 게시 (승인 전)"]);
  assert.equal(s.config.env.autoApprove, false);   // 받은 config는 바꾸지 않는다
  assert.equal(store.readRecord(s.out, "2026-12-16").approved, false);
  assert.match(store.renderIndex(s.out), /\| 2026-12-16 \| 게시\(승인 전\) \|/);

  await publishApproved(s.config, "2026-12-16", { update, createPresentationNoteFlow: fakeFlow([]), now });
  assert.equal(s.calls[1].config.env.autoApprove, false);
  assert.equal(Object.hasOwn(s.calls[1].options, "emptySectionOnly"), false);
  assert.equal(store.readRecord(s.out, "2026-12-16").approved, true);
  assert.match(store.renderIndex(s.out), /\| 2026-12-16 \| 게시 \|/);
});

test("AUTO_APPROVE still refuses an unreviewed publication", async (t) => {
  const s = setup(t);
  s.config.env.autoApprove = true;
  await assert.rejects(publishApproved(s.config, "2026-12-16", { unreviewed: true, update: async () => { s.calls.push(1); } }), { code: "WEEKLY_PUBLISH_AUTO_APPROVE" });
  assert.equal(s.calls.length, 0);
});

test("an unreviewed publication keeps removed status claims out of the wiki and prints them", async (t) => {
  const s = setup(t, UNDATED);
  const printed = [];
  t.mock.method(console, "log", (line) => { printed.push(String(line)); });
  const update = async (_c, _d, options) => { s.calls.push(options); };
  await publishApproved(s.config, "2026-12-16", { update, createPresentationNoteFlow: fakeFlow([]), now, unreviewed: true });
  assert.equal(s.calls[0].draftContent.includes("미해결"), false);
  assert.equal(s.calls[0].reviewBlock.includes("미해결"), false);
  assert.ok(printed.some((line) => /위키에 싣지 않은 문장/.test(line) && /샘플 도구 고정 버그 미해결/.test(line)), printed.join("\n"));
});

test("an unreviewed publication ignores validation bypasses and registers only tagged notes", async (t) => {
  const seen = [];
  const factory = (args) => { seen.push(args.config.env.presentationNoteMode); return fakeFlow([])(); };
  for (const bypass of [{ validationOverride: true }, { validationMode: "warn" }]) {
    const s = setup(t, DATED);
    Object.assign(s.config.env, bypass, { presentationNoteMode: "auto" });
    let handed;
    const options = { update: async (_c, _d, o) => { handed = o.assertReady; }, createPresentationNoteFlow: factory, now };
    await publishApproved(s.config, "2026-12-16", { ...options, unreviewed: true });
    assert.throws(() => handed(UNDATED), { code: "WEEKLY_PUBLISH_NOT_READY" });
    await publishApproved(s.config, "2026-12-16", options);
    handed(UNDATED);   // 승인 게시는 지금처럼 설정을 따른다
  }
  assert.deepEqual(seen, ["tagged", "auto", "tagged", "auto"]);
  const off = setup(t, DATED);
  off.config.env.presentationNoteMode = "off";
  await publishApproved(off.config, "2026-12-16", { update: async () => {}, createPresentationNoteFlow: factory, now, unreviewed: true });
  assert.equal(seen.pop(), "off");
});

test("an unreviewed publication does not close completed notes", async (t) => {
  const s = setup(t);
  const log = [];
  const options = { update: async () => PUBLISHED, createPresentationNoteFlow: fakeFlow(log), now };
  await publishApproved(s.config, "2026-12-16", { ...options, unreviewed: true });
  assert.equal(log.includes("close"), false);
  await publishApproved(s.config, "2026-12-16", options);
  assert.equal(log.filter((x) => x === "close").length, 1);
});

const RANGE = { startInclusive: "2026-12-08T06:20:00.000Z", endExclusive: "2026-12-15T05:02:00.000Z" };
const withRange = (range = RANGE) => JSON.stringify({ ...JSON.parse(SEALED), range });

test("a publication marks how far its sources go in the wiki, on screen and in the record", async (t) => {
  for (const unreviewed of [true, false]) {
    const s = setup(t, DRAFT, withRange());
    const printed = [];
    const log = t.mock.method(console, "log", (line) => { printed.push(String(line)); });
    const update = async (_c, _d, options) => { s.calls.push({ options, printed: [...printed] }); return PUBLISHED; };
    await publishApproved(s.config, "2026-12-16", { update, createPresentationNoteFlow: fakeFlow([]), now, unreviewed });
    log.mock.restore();
    assert.equal(s.calls[0].options.reviewedRange, "12/08 15:20 ~ 12/15 14:02");
    assert.ok(s.calls[0].printed.includes("검토 범위: 12/08 15:20 ~ 12/15 14:02"), s.calls[0].printed.join("\n"));
    assert.deepEqual(store.readRecord(s.out, "2026-12-16").reviewedRange, { start: RANGE.startInclusive, end: RANGE.endExclusive });
  }
});

test("a declined publication leaves the last mark in place", async (t) => {
  const s = setup(t, DRAFT, withRange());
  const publish = (update) => publishApproved(s.config, "2026-12-16", { update, createPresentationNoteFlow: fakeFlow([]), now });
  await publish(async () => PUBLISHED);
  fs.writeFileSync(store.weekFile(s.out, "2026-12-16", "snapshot"), withRange({ ...RANGE, endExclusive: "2026-12-15T21:00:00.000Z" }));
  await publish(async () => undefined);
  assert.equal(store.readRecord(s.out, "2026-12-16").reviewedRange.end, RANGE.endExclusive);
  await publish(async () => PUBLISHED);
  assert.equal(store.readRecord(s.out, "2026-12-16").reviewedRange.end, "2026-12-15T21:00:00.000Z");
});

test("the next report starts at the minute the posted one ended", async (t) => {
  const s = setup(t);
  const { startWeek } = require("../weekly-draft-start");
  const start = (date, at) => startWeek(s.config, date, { now: () => new Date(at), refresh: true, collect: async (_config, _date, options) => {
    const range = options.deps.dateRange();
    const snapshot = { ...JSON.parse(SEALED), collectedAt: at, range: { startInclusive: range.startInclusive, endExclusive: range.endExclusive } };
    fs.mkdirSync(path.dirname(options.snapshotPath), { recursive: true });
    fs.writeFileSync(options.snapshotPath, JSON.stringify(snapshot));
    return { snapshot };
  } });
  const first = await start("2026-12-16", "2026-12-15T06:20:41.500Z");
  await publishApproved(s.config, "2026-12-16", { update: async () => PUBLISHED, createPresentationNoteFlow: fakeFlow([]), now });
  const next = await start("2026-12-23", "2026-12-22T02:00:00.000Z");
  assert.equal(next.range.start.getTime(), first.range.end.getTime() + 1);
  assert.equal(next.range.start.toISOString(), "2026-12-15T06:20:00.000Z");
});

test("an underline clean-up is not reported as a sentence left out of the wiki", async (t) => {
  const s = setup(t, `${HEADER}\n\n- PIM\n  - <u>새 초안 내용\n  - 샘플 설정 TODO\n`);
  const printed = [];
  t.mock.method(console, "log", (line) => { printed.push(String(line)); });
  await publishApproved(s.config, "2026-12-16", { update: async () => {}, createPresentationNoteFlow: fakeFlow([]), now, unreviewed: true });
  const about = (label) => printed.filter((line) => line.startsWith(`${label}: `));
  assert.equal(about("위키에 싣지 않은 문장").length, 1, printed.join("\n"));
  assert.match(about("위키에 싣지 않은 문장")[0], /TODO/);
  assert.deepEqual(about("자동으로 고친 표기"), ["자동으로 고친 표기: 밑줄 표기를 자동 정리함 — 게시 내용 확인 필요"]);
});

const LINKED = `${HEADER}\n\n- PIM\n  - 샘플 도구 고정 버그 미해결\n    - 자료: [버그 정리](https://claude.ai/artifact/AAAA1111BBBB)\n  - 새 초안 내용 1.5\n    - 자료: [측정 7판 보류 목록](https://claude.ai/artifact/CCCC2222DDDD)\n`;
const LINKED_EVIDENCE = "| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |\n|---|---|---|---|---|---|\n| 5 | 1.5 | snapshot | rawContent | 측정한 새 초안 내용 1.5 | - |\n";

test("a document link stays under its line and is not read as a report line", async (t) => {
  const s = setup(t, LINKED, JSON.stringify({ status: "sealed", contentHash: "hash-1", presentationCandidates: [], rawContent: "측정한 새 초안 내용 1.5" }));
  fs.writeFileSync(store.weekFile(s.out, "2026-12-16", "evidence"), LINKED_EVIDENCE);
  const update = async (_config, _date, options) => { s.calls.push(options); options.assertReady(`${options.draftContent}\n*작성: x*`); };
  await publishApproved(s.config, "2026-12-16", { update, now });
  assert.equal(s.calls[0].draftContent, `${HEADER}\n\n- PIM\n  - 새 초안 내용 1.5\n    - 자료: [측정 7판 보류 목록](https://claude.ai/artifact/CCCC2222DDDD)\n`);
  assert.match(s.calls[0].reviewBlock, /«자료: 버그 정리» — 붙어 있던 문장과 함께 뺌/);
  assert.equal(/수치|측정 7판/.test(s.calls[0].reviewBlock), false);
});

test("a document link stays when the line above it is marked for a number check", async (t) => {
  const link = "    - 자료: [측정표](https://claude.ai/artifact/AAAA1111BBBB)\n";
  const s = setup(t, DRAFT + link);
  await publishApproved(s.config, "2026-12-16", { update: async (_config, _date, options) => { s.calls.push(options); }, now });
  assert.equal(s.calls[0].draftContent, DRAFT_WITH_NOTE + link);
});

test("a link separated by a blank line is removed with its sentence too", async (t) => {
  const s = setup(t, LINKED.replace("미해결\n", "미해결\n\n"), JSON.stringify({ status: "sealed", contentHash: "hash-1", presentationCandidates: [], rawContent: "측정한 새 초안 내용 1.5" }));
  fs.writeFileSync(store.weekFile(s.out, "2026-12-16", "evidence"), LINKED_EVIDENCE.replace("| 5 |", "| 6 |"));
  await publishApproved(s.config, "2026-12-16", { update: async (_config, _date, options) => { s.calls.push(options); }, now });
  assert.equal(s.calls[0].draftContent, `${HEADER}\n\n- PIM\n\n  - 새 초안 내용 1.5\n    - 자료: [측정 7판 보류 목록](https://claude.ai/artifact/CCCC2222DDDD)\n`);
});

test("a draft with a link or an address is not posted without the author's approval", async (t) => {
  for (const line of [
    "    - 자료: [지연 999 ms](https://docs.example.invalid/a)",
    "    - 자료: [가](https://docs.example.invalid/a) [나](https://docs.example.invalid/b)",
    "    ↳ 자료: [가](https://docs.example.invalid/a_(1))",
    "    - 자료 : [가](/attachments/12)",
    "  - 결과는 https://docs.example.invalid/a 참고",
    "  - 결과는 WWW.example.invalid/a 참고",
    "  - 결과는 [[다른 페이지]] 참고",
    "  - 결과는 [원문][1] 참고",
    "[1]: /attachments/12",
    "  - 결과는 <//docs.example.invalid/a> 참고",
    '  - 결과는 <A href="/attachments/12">원문</A> 참고',
    "  - 결과는 someone@example.invalid에 문의",
    "  - 결과는 someone&#64;example.invalid에 문의",
    "  - 결과는 someone&#X40;example.invalid에 문의",
    "  - 결과는 someone&commat;example.invalid에 문의",
  ]) {
    const s = setup(t, `${DRAFT}${line}\n`);
    const update = async (_config, _date, options) => { s.calls.push(options); };
    await assert.rejects(publishApproved(s.config, "2026-12-16", { update, now, unreviewed: true }), (error) => {
      assert.equal(error.code, "WEEKLY_PUBLISH_ADDRESS", line);
      assert.ok(error.message.includes(line.trim()), line);
      return true;
    });
    assert.deepEqual(s.calls, [], line);
  }
});

test("an address that appears only after the text is cleaned up is not posted without approval", async (t) => {
  for (const gap of ["<u>", "\u{1F600}"]) {
    const s = setup(t, `${DRAFT}  - 결과는 http:/${gap}/docs.example.invalid/a 참고\n`);
    const update = async (_config, _date, options) => { s.calls.push(options); };
    await assert.rejects(publishApproved(s.config, "2026-12-16", { update, now, unreviewed: true }), { code: "WEEKLY_PUBLISH_ADDRESS" }, gap);
    assert.deepEqual(s.calls, [], gap);
  }
});

test("characters the wiki cannot store are dropped before the draft is checked", async (t) => {
  const s = setup(t, `${DRAFT}  - 원인 <u\u{1F600}>확인\n`);
  const update = async (_config, _date, options) => { s.calls.push(options); await options.assertReady(options.draftContent); };
  await publishApproved(s.config, "2026-12-16", { update, now, unreviewed: true });
  assert.ok(s.calls[0].draftContent.endsWith("  - 원인 확인\n"), s.calls[0].draftContent);
});

test("signs that do not make a link are posted without approval", async (t) => {
  const line = "  - <u>지연 측정</u> 준비, 목표 a/b < 기준, 작업 #123, R&D; A&B 비교";
  const s = setup(t, `${DRAFT}${line}\n`);
  await publishApproved(s.config, "2026-12-16", { update: async (_config, _date, options) => { s.calls.push(options); }, now, unreviewed: true });
  assert.ok(s.calls[0].draftContent.includes(line));
});
