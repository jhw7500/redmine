# 기존 Notion 페이지에 이어 쓴 내용 수집 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 구간 전에 만든 Notion 페이지에 구간 안에 이어 쓰거나 고친 내용이 그 주 주간보고에 들어간다.

**Architecture:** 지금 Notion 수집이 모두 끝난 뒤, 새 모듈이 `last_edited_time`으로 기존 페이지를 찾고 문단 시각으로 이번 글과 옛 글을 나눈다. 이번 글만 스냅샷에 넣고, 옛 글은 08:00 자동 초안이 읽어 참고로만 준다. 근거 점검은 옛 글만 댄 줄을 막는다.

**Tech Stack:** Node 18+ 표준 라이브러리, `node --test`, Notion API 2022-06-28.

**Spec:** `docs/superpowers/specs/2027-01-02-notion-existing-page-updates-design.md`

## Global Constraints

- 의존성을 더하지 않는다. `package.json`은 없다.
- 지금 수집(`collectNotionItems`)의 동작과 요청 순서를 바꾸지 않는다.
- 추가 조회는 요청마다 20초, 전체 3분을 넘기지 않는다. 429와 5xx, 연결 실패는 모두 4번까지 부른다.
- 추가 조회의 어떤 실패도 수집 상태를 `partial`로 만들지 않는다.
- 제목 표시는 `(기존 페이지에 추가)`, 요약 한 줄은 `YYYY-MM-DD 추가: <글>`, 최대 세 줄, 첫 문단은 220자까지다.
- 공개 저장소다. 시험과 문서에는 지어낸 글만 쓴다.

## Review Focus

1. 추가된 것이 그림이나 구분선뿐이라 글이 없는 페이지: 싣지 않는다. (Task 1)
2. 날짜 제목이 없거나 구분 기호가 다른 추가 글: 요약 한 줄이 비거나 기호로 시작하지 않는다. (Task 1)
3. 제목이나 이번 글이 비밀값 검사에 걸리는 페이지: 그 페이지만 빠지고, 걸린 제목은 알림에 나오지 않는다. (Task 2)
4. Notion이 계속 429를 돌려주거나 응답하지 않는다: 3분 안에 끝나고 남은 페이지가 모두 알림에 나온다. (Task 2)
5. 추가 조회 뒤라 호출 제한에 걸린 새 페이지의 본문: 기다렸다 다시 불러 초안에 넣는다. (Task 3)
6. 옛 글 인용에 이번 날짜 행만 붙인 줄: 막는다. (Task 3)

---

### Task 1: 이번 글과 옛 글 나누기

**Files:** Create `lib/notion-page-changes.js`, `lib/__tests__/notion-page-changes.test.js`. Modify `lib/notion-briefing.js`(문장 끝에서 줄이는 `shorten(text, maxLength = 220)`을 나눠 내보내기).

**Interfaces:**
- Produces: `splitBlocks(blocks, start, end) → { changed: Block[], earlier: Block[], changedAt: string|null }` (`start`, `end`는 ISO 글, 양 끝 포함, 중첩은 `__children`), `changeSummary(changed, changedAt) → string`(글이 없으면 `""`), `EXISTING_MARK = "(기존 페이지에 추가)"`.

- [ ] **Step 1: 실패하는 시험.** 경계 시각(시작과 끝 포함), 구간 전에 만들고 구간 안에 고친 문단, 구간 뒤에 만든 문단 제외, 중첩만 바뀐 목록, 표의 머리글과 바뀐 행, 윗줄만 바뀐 목록의 하위 줄은 옛 글, 글 없는 블록만 바뀐 페이지의 요약은 빈 글, 제목 구분 기호 `—` `·` `:` `(…)`, 결과 없는 제목은 첫 문단, 날짜 제목이 없으면 첫 글, 최신 세 줄.
- [ ] **Step 2:** `node --test lib/__tests__/notion-page-changes.test.js` → 모듈이 없어 실패.
- [ ] **Step 3: 구현.** 글이 없는 컨테이너(`table`, `column_list` 등)는 자기 시각이 아니라 하위 블록으로만 판단한다.
- [ ] **Step 4:** 같은 명령 → 통과.

### Task 2: 추가 조회와 스냅샷

**Files:** Modify `lib/notion-page-changes.js`, `lib/collect-notion-api.js`(동작은 그대로 두고 내보내기), `lib/report-snapshot.js`, `lib/weekly-draft-start.js`. Test `notion-page-changes.test.js`, `report-snapshot.test.js`, `weekly-draft-start.test.js`.

**Interfaces:**
- Produces: `collectPageUpdates(config, start, end, apiKey, { knownIds: Set<string>, fetchImpl, wait, now }) → { items, skipped }`. `skipped`는 `{ db, pageId?, title?, reason }[]`이고 DB 전체가 빠지면 `pageId`가 없다. `bodyReader(apiKey, { start, end }, options) → { fetchPage, fetchEarlier }`(둘 다 `(pageId) => Promise<string>`). 스냅샷 `skippedPageUpdates`. `startWeek`의 반환값 `skippedUpdates: string[]`.

- [ ] **Step 1: 실패하는 시험.** DB 네 곳의 기존 페이지가 항목이 된다. 구간 뒤에 다른 문단을 고친 페이지도 들어간다. 한 DB의 조회가 계속 503이면 나머지는 모으고 그 DB를 `skipped`에 넣는다. 429 뒤 성공, 시간 초과, 비밀값이 든 글과 제목. 스냅샷은 추가 조회가 실패해도 `sealed`이고 지금 항목이 그대로 있으며, 기존 페이지는 발표노트 후보와 자료 링크에 없다. 07:00 원문에 표시가 붙은 제목과 요약 줄이 있다.
- [ ] **Step 2: 지금 동작을 지키는 시험.** 이미 모은 페이지, 구간 안에 만든 페이지, 속성만 바뀐 페이지, `report=none` 페이지는 항목이 되지 않는다.
- [ ] **Step 3:** 실패 확인 → 구현 → 통과 확인.

### Task 3: 자동 초안의 입력과 근거 점검

**Files:** Modify `lib/weekly-draft-auto-input.js`, `lib/weekly-draft-auto.js`. Test `weekly-draft-auto-input.test.js`, `weekly-draft-auto.test.js`.

**Interfaces:**
- Consumes: 항목의 `existingPage: { createdAt, changedText }`, `bodyReader`, `EXISTING_MARK`, `skippedUpdates`.
- Produces: `readPages(snapshot, { fetchPage, fetchEarlier, assertSafe })`의 기존 페이지 값은 `{ createdAt, changedText, earlierText }`이고 읽지 못한 옛 글은 `null`이다. 새 페이지 값은 지금처럼 글자열이다.

- [ ] **Step 1: 실패하는 시험.** 본문 파일이 두 부분이다. 옛 글만, 제목만, 옛 글과 날짜 행만 댄 줄은 `snapshot`과 `notion` 어느 쪽이든 막는다. 이번 글의 근거가 함께 있으면 통과한다. 옛 글을 읽지 못해도 이번 글로 초안을 쓴다. 뺀 페이지가 개인 메시지에 나오고 위키에는 없다.
- [ ] **Step 2:** 실패 확인 → 구현 → 통과 확인.

### Task 4: 문서와 전체 확인

**Files:** Modify `docs/weekly-draft-procedure.md`(2, 3, 6, 14절), `README.md`.

- [ ] **Step 1:** 수집 기준, DB 밖 페이지는 대상이 아님, 근거 규칙을 적는다.
- [ ] **Step 2:** `node --test lib/__tests__/*.test.js` → 실패 0, 건너뜀 0. 변경 전에도 모두 통과했다.
- [ ] **Step 3:** 새 시험을 `c8eae7b`의 `lib/`에 얹어 실행해, 변경을 검출하는 시험이 실패하고 지키는 시험이 통과하는지 확인한다.
