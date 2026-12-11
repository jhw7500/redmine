# 주간보고 초안 작성 절차

Claude Code와 Codex가 함께 읽는다. 작성자가 이번 주 초안을 요청하면 이 순서를 따른다.
명령은 저장소 루트에서 실행한다. 산출물은 `out/weekly/<회의일>/`에 모인다.

## 1. 언제 쓰나

작성자가 주간보고 초안을 요청할 때 쓴다.
수요일 06:05~07:05에는 `start`와 `publish`를 실행하지 않는다.

## 2. 수집

```bash
./run-weekly-draft-env.sh start [회의일]
```

다시 수집할 때는 `--refresh`를 붙인다.
다시 수집한 뒤에는 `new-since-last.md`의 줄만 추가 후보로 본다.

게시는 끝까지 수집된(`status: sealed`) `snapshot.json`이 있어야 한다.
처음 수집이 끝까지 되지 않으면 `snapshot.json`이 덜 된 상태로 남는다. 원인을 고친 뒤 `--refresh`로 다시 수집한다.
다시 수집이 끝까지 되지 않으면 기존 `snapshot.json`은 그대로 남고, 덜 된 결과는 `snapshot-refresh-failed.json`에 남는다.

## 3. 읽을 것

`start`가 출력한 안내문에 적힌 경로를 읽는다.

- 스냅샷: `out/weekly/<회의일>/snapshot.json`
- 작성 기준: `docs/weekly-report-writing-guide.md`
- 예시 모음: `out/weekly/guide-examples.md`
- 이전 최종본: 가장 최근 것이 지난주 보고서다.

스냅샷 밖에서는 두 가지만 읽기 전용으로 연다.
`repo-config.json`에 적힌 저장소의 git 이력, 그리고 스냅샷에 나온 Notion 페이지 본문이다.

## 4. 쓸 것

주 폴더에 네 파일을 쓴다.

- `draft.md`
- `evidence.md`
- `questions.md` (7개 이내)
- `sources-opened.md`

`draft.md`는 섹션 머리줄로 시작하고 본문만 담는다.

```
#### <span style="color:blue">조현우</span>
```

서명 줄과 끝의 `---`는 게시할 때 붙는다. 쓰지 않는다.

## 5. 수치 규칙

- 원천에서 직접 확인한 값만, 원천 표기 그대로 쓴다.
- 확인하지 못했거나 근거가 약한 값은 초안에 넣지 않는다. 질문 목록에 적는다.
- 조건이 다른 측정을 한 줄에서 비교하지 않는다.

## 6. 근거표 형식

`evidence.md`의 머리줄은 정확히 아래와 같다.

```
| 초안 줄 번호 | 값 | 출처 종류 | 출처 위치 | 원문 인용 | 출처 최종 수정 시각 |
```

- `출처 종류`는 `snapshot`, `notion`, `git` 가운데 하나다.
- `값`에는 그 줄의 숫자가 든 토큰을 모두 넣는다. 모델·규격 이름 속 숫자도 원문 표기로 넣는다.
- 인용 안의 `|`는 `\|`로 쓴다.
- 인용을 줄일 때는 `…`를 쓴다.
- 초안을 고쳐 줄 번호가 바뀌면 근거표의 줄 번호도 고친다.

## 7. 점검

```bash
node scripts/weekly-draft.js check <회의일>
```

결과는 `check.md`에 남는다. 표시일 뿐이며 초안을 막지 않는다.
`근거표에 없는 수치`가 있으면 근거를 보탠다. 보탤 수 없으면 그 값을 빼고 질문 목록으로 옮긴다.

## 8. 작성자에게 보고

초안, 질문 목록, 점검 요약을 함께 보여 준다.

## 9. 미해결 문구

초안에 미해결·미완료·보류·TODO 류 문구를 넣을 때는 `AGENTS.md`의 "미해결 / 미완료" 절을 따른다.
git 로그를 대조하고 as-of 날짜를 붙인다.

`publish`는 기존 수요일 게시(`MODE=update`)와 같은 검사를 위키 요청 전에 한다. 미리보기도 같다.
아래 줄이 있으면 `WEEKLY_PUBLISH_NOT_READY`로 멈춘다.

- 기준일이 없는 미해결 문구
- 기준일 뒤 git에 해결 흔적이 있는 문구 (해결됐으면 완료 항목으로 옮긴다)
- pickaxe로 확인할 코드 심볼이 없는 문구
- `repo-config.json`의 저장소를 확인할 수 없는 문구

## 10. 게시

게시 전에 항상 미리보기를 먼저 실행한다.
미리보기도 cron과 같은 잠금(`out/report-run.lock`)을 잡는다. 1절의 수요일 시간대에는 실행하지 않는다. 잠금이 걸려 있으면 종료 코드 75로 바로 끝난다.

```bash
printf 'n\n' | ./run-weekly-draft-env.sh publish <회의일>
```

미리보기는 현재 위키 섹션, 새 섹션, 발표노트 등록 대상의 개수와 제목을 출력한다. 세션은 이 세 가지를 작성자에게 함께 보여 준다. `n`을 입력하면 종료 코드는 3이다.
위키의 현재 섹션이 마지막으로 게시한 `final.md`와 다르면 누군가 위키를 직접 고친 것이다. 작성자에게 이를 먼저 알린 뒤 게시를 묻는다.

목록에는 게시 명령에서 적용한 `PRESENTATION_NOTE_MODE`가 표시된다. `tagged`(기본)와 `suggest`에서는 태그가 붙은 노트만, `auto`에서는 자동 후보까지 포함한다. 같은 노션 페이지는 한 번만 표시한다. 이미 Redmine 작업이 있는 노트는 승인 시 그 작업을 재사용한다. `off`에서는 대상이 0건이며 완료 작업도 닫지 않는다.

작성자가 이 대화에서 그 미리보기와 등록 대상을 보고 게시를 명시한 뒤에만 아래 명령을 실행한다.
미리보기를 보여 준 뒤 `draft.md`를 고치거나, `start --refresh`로 다시 수집하거나, 발표노트 모드를 바꿨으면 그 미리보기는 지난 것이다. 미리보기와 등록 대상을 다시 보여 주고 게시 지시를 다시 받는다.

```bash
printf 'y\n' | ./run-weekly-draft-env.sh publish <회의일> --provider <codex|claude>
```

작성자가 터미널에서 직접 실행해 `y`를 입력해도 된다.
미리보기를 보여 주기 전이나 작성자의 지시 없이 `y`를 넣지 않는다.

`y`를 넣으면 위키 게시와 함께 위의 등록 대상을 Redmine 작업으로 등록하고, 섹션 끝 `**발표노트(상세)**` 블록에 링크한다.
등록할 노트가 있으면 `NOTION_API_KEY`가 필요하다.
게시가 끝나면 `발표완료` 태그 노트의 작업을 닫는다.

게시 전에 멈추는 경우와 할 일은 아래와 같다. 위키와 작업에는 아무것도 쓰지 않은 상태다.

| 코드 | 뜻 | 할 일 |
|---|---|---|
| `WEEKLY_SNAPSHOT_MISSING` | 주 폴더에 수집 스냅샷이 없다 | `start`로 수집한다 |
| `WEEKLY_SNAPSHOT_NOT_SEALED`, `WEEKLY_SNAPSHOT_INVALID` | 스냅샷이 끝까지 수집되지 않았거나 읽을 수 없다 | `start --refresh`로 다시 수집한다 |
| `WEEKLY_PUBLISH_NOT_READY` | 9절의 미해결 문구 검사에 걸렸다 | 메시지에 나온 줄을 고친다 |
| `WEEKLY_DRAFT_HEADER`, `WEEKLY_DRAFT_SIGNATURE` | 머리줄이 맞지 않거나 서명 줄이 있다 | 그 줄을 고치거나 지운다 |
| `WEEKLY_RECORD_INVALID` | 주 폴더의 `record.json`을 읽을 수 없다 | 작성자에게 알린다 |

`WEEKLY_PUBLISH_UNVERIFIED`는 다르다. 위키나 발표노트 작업에 이미 써졌을 수 있다.
다시 실행하지 않는다. 위키 페이지와 작업을 직접 확인하고 작성자에게 알린다.

`WEEKLY_PUBLISH_ARCHIVE_FAILED`는 위키 버전을 확인한 뒤 로컬 보관 중에 실패했다는 뜻이다. 재게시하지 않는다.
오류에 표시된 회의일과 위키 버전에서 작성자 섹션을 확인하고, 주 폴더의 `final.md`와 `record.json`을 그 버전과 대조한다.
`INDEX.md`만 실패했다면 저장 오류를 해소한 뒤 아래 `status` 명령으로 색인을 다시 만든다. 이 오류로 중단된 실행에서는 발표완료 작업의 자동 종료 단계에 도달하지 않는다.

## 11. 끝난 뒤

```bash
node scripts/weekly-draft.js status
```

현황을 작성자에게 보여 준다. 같은 내용이 `out/weekly/INDEX.md`에 있다.

## 12. 재현 평가

작성 기준이 쓸 만한지 지난 주로 확인할 때 쓴다.

1. `node scripts/weekly-draft.js eval-prepare <회의일>`로 평가 폴더를 만든다.
2. 후보 초안을 만드는 쪽은 그 폴더의 `input/`만 읽고, 산출물을 그 폴더에 쓴다.
3. `node scripts/weekly-draft.js score <회의일> --candidate <평가 폴더>/draft.md --out <평가 폴더>/score.md`로 채점한다.
4. 항목 단위 판정은 사람이 읽어 `items.md`에 적는다.

작성 기준을 고칠 때 근거로 쓴 주는 그때부터 참고용이다. 그 주의 점수로 고친 기준을 평가하지 않는다.

## 13. 공개 저장소 주의

이 저장소는 공개 저장소다.
실제 보고서 문장과 측정값은 `out/weekly/` 밖의 추적 파일에 옮기지 않는다.
