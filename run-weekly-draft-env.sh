#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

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
