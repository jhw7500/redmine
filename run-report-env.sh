#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
_requested_mode="${MODE:-}"
_requested_weekly_profile="${REDMINE_WEEKLY_PROFILE:-}"
_requested_pair_depth="${WEEKLY_PUBLISH_DEPTH:-2}"
_requested_briefing_channel_set=${SLACK_BRIEFING_CHANNEL_ID+x}
_requested_briefing_channel=${SLACK_BRIEFING_CHANNEL_ID:-}
_requested_meeting_date_set=0
_requested_output_dir_set=0
_requested_snapshot_path_set=0
if [[ ${MEETING_DATE+x} ]]; then
  _requested_meeting_date_set=1
  _requested_meeting_date=$MEETING_DATE
fi
if [[ ${OUTPUT_DIR+x} ]]; then
  _requested_output_dir_set=1
  _requested_output_dir=$OUTPUT_DIR
fi
if [[ ${SNAPSHOT_PATH+x} ]]; then
  _requested_snapshot_path_set=1
  _requested_snapshot_path=$SNAPSHOT_PATH
fi

# 알림 자격증명 읽기(repowire_conf_value)와 알림 보내기(send_alert)
# shellcheck source=scripts/send-alert.sh
source "$ROOT/scripts/send-alert.sh"

# .env를 읽다가 멈추면 아래쪽의 실패 알림까지 가지 못한다. 읽는 동안만 걸어 두고 여기서 알린다.
alert_env_failure() {
  local status=$?
  send_alert "[ALERT] $(date '+%F %T') redmine 설정(.env)을 읽지 못해 멈춤 — MODE=${_requested_mode:-${MODE:-generate}} exit=${status} (로그: $ROOT/out/cron.log)" \
    critical "Redmine 설정 읽기 실패" "exit=${status}"
  exit "$status"
}

if [[ -f "$ROOT/.env" ]]; then
  trap alert_env_failure EXIT
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
  trap - EXIT
fi

if [[ -n "$_requested_mode" ]]; then
  export MODE="$_requested_mode"
else
  export MODE="${MODE:-generate}"
fi
unset _requested_mode

# Pair publication is an explicit per-invocation choice; .env must not select depth3 silently.
if [[ "$MODE" == weekly-pair-* ]]; then
  export WEEKLY_PUBLISH_DEPTH="$_requested_pair_depth"
  if [[ $_requested_briefing_channel_set == x ]]; then
    export SLACK_BRIEFING_CHANNEL_ID="$_requested_briefing_channel"
  fi
fi
unset _requested_pair_depth _requested_briefing_channel_set _requested_briefing_channel

if [[ -n "$_requested_weekly_profile" ]]; then
  _weekly_profile=$_requested_weekly_profile
else
  _weekly_profile=${REDMINE_WEEKLY_PROFILE:-}
fi
unset _requested_weekly_profile

case $_weekly_profile in
  "")
    ;;
  prepare-auto|prepare|prepare-claude)
    export AI_SUMMARIZE=1
    if [[ $_weekly_profile == prepare-claude ]]; then
      export AI_PROVIDER=claude
      export AI_MODEL=opus
    else
      export AI_PROVIDER=codex
      export AI_MODEL=gpt-6.2-sol
    fi
    if [[ $_weekly_profile == prepare-auto ]]; then
      export AI_QUOTA_FALLBACK_PROVIDER=claude
      export AI_QUOTA_FALLBACK_MODEL=opus
    else
      unset AI_QUOTA_FALLBACK_PROVIDER AI_QUOTA_FALLBACK_MODEL
    fi
    export AI_EFFORT=low
    export AI_GENERATION_METHOD=source_selection
    export AI_GENERATION_SCOPE=whole
    export SOURCE_SELECTION_FALLBACK=1
    export REPORT_DEPTH=2
    export VALIDATION_MODE=block
    export VALIDATION_OVERRIDE=0
    export PRESENTATION_NOTE_MODE=suggest
    ;;
  publish)
    export AUTO_APPROVE=1
    export REPORT_DEPTH=2
    export VALIDATION_MODE=block
    export VALIDATION_OVERRIDE=0
    export PRESENTATION_NOTE_MODE=suggest
    ;;
  *)
    echo "unknown weekly profile: $_weekly_profile" >&2
    exit 64
    ;;
esac

if [[ -n "$_weekly_profile" ]]; then
  if [[ $_requested_meeting_date_set -eq 1 ]]; then
    export MEETING_DATE="$_requested_meeting_date"
  fi
  if [[ $_requested_output_dir_set -eq 1 ]]; then
    export OUTPUT_DIR="$_requested_output_dir"
  fi
  if [[ $_requested_snapshot_path_set -eq 1 ]]; then
    export SNAPSHOT_PATH="$_requested_snapshot_path"
  fi
fi
unset REDMINE_WEEKLY_PROFILE _weekly_profile
unset _requested_meeting_date_set _requested_output_dir_set _requested_snapshot_path_set
unset _requested_meeting_date _requested_output_dir _requested_snapshot_path 2>/dev/null || true

# NOTION_API_KEY는 ~/.bashrc를 single source of truth로 사용한다.
# 해당 줄을 eval 로 실행하지는 않는다 — .bashrc 한 줄에 다른 명령이 이어 붙어 있으면
# 키를 읽으려다 그 명령까지 함께 실행된다. 값만 잘라 대입한다.
# 값 문자 집합을 화이트리스트로 고정하지 않고 구분자(공백·세미콜론·따옴표)로 자른다 —
# 토큰 형식이 바뀌어도 값이 잘리지 않고, sed -E 없이 bash 파라미터 확장만 쓴다.
if [[ -z "${NOTION_API_KEY:-}" && -f "$HOME/.bashrc" ]]; then
  _notion_line=$(grep -E '^[[:space:]]*export[[:space:]]+NOTION_API_KEY=' "$HOME/.bashrc" | tail -1 || true)
  if [[ -n "$_notion_line" ]]; then
    _notion_value=${_notion_line#*NOTION_API_KEY=}   # = 뒤 전체
    # 따옴표로 감쌌으면 닫는 따옴표까지가 값이다 — 값 안의 세미콜론·공백을 보존한다.
    # 감싸지 않았으면 공백이나 세미콜론에서 자른다(주석·후속 명령 절단).
    case $_notion_value in
      \"*) _notion_value=${_notion_value#\"}; _notion_value=${_notion_value%%\"*} ;;
      \'*) _notion_value=${_notion_value#\'}; _notion_value=${_notion_value%%\'*} ;;
      *)  _notion_value=${_notion_value%%[[:space:]]*}; _notion_value=${_notion_value%%;*} ;;
    esac
    if [[ -n "$_notion_value" ]]; then
      export NOTION_API_KEY="$_notion_value"
    fi
    unset _notion_value
  fi
  unset _notion_line
fi

export TZ=Asia/Seoul
export PATH="/home/jhw/.nvm/versions/node/v24.12.0/bin:/home/jhw/.local/bin:$PATH"

if [[ "$MODE" == weekly-pair-send || "$MODE" == weekly-draft-auto ]]; then
  export SLACK_BOT_TOKEN="${SLACK_BOT_TOKEN:-$(repowire_conf_value slack bot_token)}"
  # The existing failure-alert channel may be shared. Private reports require an explicit destination.
  # Never fall back to SLACK_CHANNEL_ID or Repowire's channel_id here.
fi

# cron 실행은 실패해도 아무도 모른 채 지나간다 (2026-07-22·07-29 게시가 2주 연속
# 조용히 누락된 원인). 실패를 반드시 눈에 띄게 남긴다.
set +e
bash "$ROOT/scripts/run-with-lock.sh" "$ROOT/out/report-run.lock" node "$ROOT/index.js"
status=$?
set -e

# 쌍 게시가 검토 블록을 붙였으면(review-needed.json) 회의 날짜당 한 번만 [REVIEW]를 보낸다.
# 래퍼는 index.js가 계산한 회의 날짜를 알 수 없으므로(publish auto는 MEETING_DATE가 없다)
# MEETING_DATE가 있으면 그 날짜만, 없으면 알림 표식이 없는 모든 날짜를 본다.
# 어떤 실패도 래퍼의 exit status를 바꾸지 않는다.
notify_review_needed() {
  local pair_root=${OUTPUT_DIR:-out} file dir detail alert
  [[ "$pair_root" = /* ]] || pair_root="$ROOT/$pair_root"
  pair_root="$pair_root/pairs"
  local -a files=()
  if [[ -n "${MEETING_DATE:-}" ]]; then
    files=("$pair_root/$MEETING_DATE/review-needed.json")
  else
    files=("$pair_root"/*/review-needed.json)
  fi
  for file in "${files[@]}"; do
    [[ -f "$file" ]] || continue
    dir=${file%/*}
    [[ -e "$dir/review-needed.notified" ]] && continue
    # "<회의 날짜> 변형 <표시 이름>, 사유 <codes>" 한 줄. 날짜가 없거나 형식이 틀리면 폴더 이름을,
    # 표시 이름(label)이 없으면 variant를 쓴다. 읽기·파싱 실패는 폴더 이름의 날짜와 고정 문구로 대체한다.
    if ! detail=$(node -e '
      const fs = require("fs"), path = require("path");
      const file = process.argv[1];
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      if (typeof j.variant !== "string" || !Array.isArray(j.codes)) process.exit(1);
      const date = typeof j.meetingDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j.meetingDate)
        ? j.meetingDate : path.basename(path.dirname(file));
      const label = typeof j.label === "string" && j.label.trim() ? j.label : j.variant;
      console.log(`${date} 변형 ${label}, 사유 ${j.codes.map(String).join(",")}`.replace(/\s+/g, " ").trim());
    ' "$file" 2>/dev/null); then
      detail="${dir##*/} (review-needed.json 읽기 실패)"
    fi
    alert="[REVIEW] $(date '+%F %T') redmine 검토 필요 — ${detail} (위키 하단 참고)"
    send_alert "$alert" normal "Redmine 검토 필요" "$alert"
    # 표식은 알림을 보낸 뒤에만 만든다. 만들지 못하면 다음 실행이 다시 보낸다.
    : > "$dir/review-needed.notified" || true
  done
  return 0
}

# 쌍 준비는 한 보고서가 실패해도 나머지를 살리려고 exit 0으로 끝난다. index.js가 남긴
# prepare-failed.json으로 어느 보고서가 왜 실패했는지 회의 날짜당 한 번 [ALERT]를 보낸다.
# 날짜 선택과 표식 규칙은 notify_review_needed와 같다.
notify_prepare_failed() {
  local pair_root=${OUTPUT_DIR:-out} file dir detail alert
  [[ "$pair_root" = /* ]] || pair_root="$ROOT/$pair_root"
  pair_root="$pair_root/pairs"
  local -a files=("$pair_root"/*/prepare-failed.json)
  [[ -z "${MEETING_DATE:-}" ]] || files=("$pair_root/$MEETING_DATE/prepare-failed.json")
  for file in "${files[@]}"; do
    [[ -f "$file" ]] || continue
    dir=${file%/*}
    [[ -e "$dir/prepare-failed.notified" ]] && continue
    if ! detail=$(node -e '
      const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      console.log(`${j.meetingDate} ${j.failures.map((f) => `depth${f.depth} ${f.code}${f.aiCode ? ` (AI 오류: ${f.aiCode})` : ""}`).join(", ")}`);
    ' "$file" 2>/dev/null); then
      detail="${dir##*/} (prepare-failed.json 읽기 실패)"
    fi
    alert="[ALERT] $(date '+%F %T') redmine 주간 보고서 준비 실패 — ${detail} (로그: $ROOT/out/cron.log)"
    send_alert "$alert" critical "Redmine 보고서 준비 실패" "$detail"
    : > "$dir/prepare-failed.notified" || true
  done
  return 0
}

if [[ $status -ne 0 ]]; then
  alert="[ALERT] $(date '+%F %T') redmine 보고 실패 — MODE=${MODE} exit=${status} (로그: $ROOT/out/cron.log)"
  send_alert "$alert" critical "Redmine 보고 실패" "MODE=${MODE} exit=${status}"
elif [[ "$MODE" == weekly-pair-publish ]]; then
  notify_review_needed || true
elif [[ "$MODE" == weekly-pair-prepare ]]; then
  notify_prepare_failed || true
fi

# 알림 표식까지 반영하되, 색인 실패는 보고서 결과나 기존 알림을 바꾸지 않는다.
node "$ROOT/scripts/artifact-index.js" || true

exit $status
