#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"

# shellcheck source=scripts/send-alert.sh
source "$ROOT/scripts/send-alert.sh"

# 페이지가 없으면 그 주 보고서를 올릴 곳이 없다. 다시 실행하면 빠진 페이지만 만든다. 미리보기 실패는 알리지 않는다.
# .env를 읽다가 멈춰도 알리도록 먼저 걸어 둔다.
alert_failure() {
  local status=$?
  if [[ $status -ne 0 && "${DRY_RUN:-}" != 1 ]]; then
    send_alert "[ALERT] $(date '+%F %T') redmine 월간 회의 페이지 생성 실패 — exit=${status} (로그: $ROOT/out/cron.log)" \
      critical "Redmine 월간 페이지 생성 실패" "exit=${status}"
  fi
  exit "$status"
}
trap alert_failure EXIT

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

export PATH="/home/jhw/.nvm/versions/node/v24.12.0/bin:/home/jhw/.local/bin:$PATH"

node "$ROOT/scaffold-month.js" "$@"
