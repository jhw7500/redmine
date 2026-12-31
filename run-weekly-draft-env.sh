#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

# shellcheck source=scripts/notion-key.sh
source "$ROOT/scripts/notion-key.sh"
load_notion_key

# 회의일 없이 start를 실행할 때의 기본 회의일(로컬 요일 기준)이 호출자 환경이나 .env의 TZ에 흔들리지 않게 고정한다.
export TZ=Asia/Seoul

# auto는 결과를 작성자의 Slack 개인 대화로 보낸다. 토큰은 run-report-env.sh와 같은 곳(~/.repowire/config.yaml의 slack 구역)에서 읽는다.
if [[ "${1:-}" == auto && -z "${SLACK_BOT_TOKEN:-}" && -f "$HOME/.repowire/config.yaml" ]]; then
  _slack_token=$(sed -n '/^slack:/,/^[^[:space:]]/{s/^[[:space:]]*bot_token:[[:space:]]*//p}' "$HOME/.repowire/config.yaml" | tr -d '"'"'"' \t\r' | head -1)
  if [[ -n "$_slack_token" && "$_slack_token" != null ]]; then
    export SLACK_BOT_TOKEN="$_slack_token"
  fi
  unset _slack_token
fi

case "${1:-}" in
  start|seed|publish|auto|link)
    exec bash "$ROOT/scripts/run-with-lock.sh" "$ROOT/out/report-run.lock" node "$ROOT/scripts/weekly-draft.js" "$@"
    ;;
  *)
    exec node "$ROOT/scripts/weekly-draft.js" "$@"
    ;;
esac
