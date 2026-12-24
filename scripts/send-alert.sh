# shellcheck shell=bash
# 크론 래퍼가 함께 쓰는 알림 함수. 실행하지 않고 source로 읽는다. 부르는 쪽이 ROOT(저장소 경로)를 먼저 정한다.

# 알림 자격증명은 repowire가 이미 쓰는 ~/.repowire/config.yaml을 single source of truth로
# 둔다. 섹션 범위를 막아 다른 섹션의 동명 키(slack.bot_token vs telegram.bot_token)를
# 집지 않게 한다. 값이 없거나 YAML null이면 빈 문자열 — 호출부가 "미설정"으로 처리한다.
repowire_conf_value() {
  local section=$1 key=$2 conf="$HOME/.repowire/config.yaml" value
  [[ -f "$conf" ]] || return 0
  value=$(sed -n "/^${section}:/,/^[^[:space:]]/{s/^[[:space:]]*${key}:[[:space:]]*//p}" "$conf" \
    | tr -d '"'"'"' \t\r' | head -1)
  [[ "$value" == "null" ]] && value=""
  printf '%s' "$value"
}

# 알림 한 줄을 모든 채널로 보낸다. 전부 best-effort라 어떤 채널이 실패해도 호출부의
# exit status를 바꾸지 않는다.
#   $1 알림 한 줄, $2 notify-send 긴급도, $3 notify-send 제목, $4 notify-send 본문
send_alert() {
  local alert=$1 urgency=$2 title=$3 body=$4 tg_token tg_chat sl_token sl_chan sl_text
  # ALERT.log가 알림을 남기는 주 방어선이다. out/은 gitignore라 clone 직후에는 없고,
  # 그 상태에서 || true가 기록 실패를 삼키면 알림 자체가 사라진다. 먼저 만들어 둔다.
  mkdir -p "$ROOT/out" || true
  # set -e 상태이므로 알림 실패(디스크 풀 등)가 exit $status 도달을 막지 않게 한다.
  echo "$alert" >&2 || true
  printf '%s\n' "$alert" >> "$ROOT/out/ALERT.log" || true
  # 데스크톱 알림은 best-effort — cron에는 세션 버스가 없을 수 있으므로 실패를 무시한다.
  DISPLAY="${DISPLAY:-:0}" \
  DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}" \
    notify-send -u "$urgency" "$title" "$body" >/dev/null 2>&1 || true

  # 원격 푸시 — 새벽 크론 실패는 화면 앞에 사람이 없어 notify-send가 사라진다.
  # 두 채널 모두 자격증명이 없으면 조용히 건너뛴다(설정 강제 아님). 하나가 실패해도
  # 나머지 채널과 exit $status 도달을 막지 않도록 전부 best-effort로 둔다.
  tg_token="${TELEGRAM_BOT_TOKEN:-$(repowire_conf_value telegram bot_token)}"
  tg_chat="${TELEGRAM_CHAT_ID:-$(repowire_conf_value telegram chat_id)}"
  if [[ -n "$tg_token" && -n "$tg_chat" ]]; then
    curl -sS -m 10 -o /dev/null \
      --data-urlencode "text=${alert}" \
      -d "chat_id=${tg_chat}" \
      "https://api.telegram.org/bot${tg_token}/sendMessage" >/dev/null 2>&1 || true
  fi

  # Slack chat.postMessage — bot_token(xoxb-)과 channel_id가 둘 다 있어야 보낸다.
  # app_token(xapp-)은 Socket Mode 수신용이라 게시에는 쓰지 않는다.
  sl_token="${SLACK_BOT_TOKEN:-$(repowire_conf_value slack bot_token)}"
  sl_chan="${SLACK_CHANNEL_ID:-$(repowire_conf_value slack channel_id)}"
  if [[ -n "$sl_token" && -n "$sl_chan" ]]; then
    # alert는 한 줄이라 JSON 문자열에 넣을 때 역슬래시와 큰따옴표만 이스케이프하면 된다.
    sl_text=${alert//\\/\\\\}
    sl_text=${sl_text//\"/\\\"}
    curl -sS -m 10 -o /dev/null \
      -H "Authorization: Bearer ${sl_token}" \
      -H "Content-type: application/json; charset=utf-8" \
      -d "{\"channel\":\"${sl_chan}\",\"text\":\"${sl_text}\"}" \
      https://slack.com/api/chat.postMessage >/dev/null 2>&1 || true
  fi
  return 0
}
