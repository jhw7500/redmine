#!/usr/bin/env bash
# 크론 실패(out/ALERT.log)를 셸 진입 시 눈에 띄게 만든다.
#
# 2026-08-12 게시 실패를 3시간 뒤에야 알아챘다. 그 시점의 알림 경로는 ALERT.log 파일과
# notify-send뿐이었는데, 전자는 아무도 열어보지 않고 후자는 새벽 크론 시간에 화면 앞에
# 사람이 없으면 사라진다. 하루에도 여러 번 여는 터미널이 가장 확실한 전달 경로다.
#
# usage:
#   redmine-alert.sh          최근 7일(월간 회의 페이지는 31일)의 미확인 실패만 출력 (없으면 무출력·exit 0)
#   redmine-alert.sh --ack    현재까지를 확인 처리
set -uo pipefail

ROOT=/home/jhw/ai/opencode/projects/redmine
LOG="$ROOT/out/ALERT.log"
ACK="$ROOT/out/ALERT.ack"
# 주 1회 크론이라 7일이 지난 알림은 다음 회차 결과로 대체된다. 계속 실패하면 새 알림이 매주
# 쌓이므로 가려지지 않는다. ALERT.log는 fallback-event 중복 판별에 쓰이니 자르지 않는다.
MAX_AGE_DAYS=7
# 월간 회의 페이지 생성은 월 1회라 다음 회차가 돌 때까지 보여준다.
MONTHLY_MAX_AGE_DAYS=31

[[ -f "$LOG" ]] || exit 0

total=$(wc -l < "$LOG" 2>/dev/null | tr -d ' ')
[[ "$total" =~ ^[0-9]+$ ]] || exit 0

seen=0
if [[ -f "$ACK" ]]; then
  seen=$(tr -d '[:space:]' < "$ACK" 2>/dev/null)
  # ack 파일이 깨졌거나 ALERT.log가 잘려 seen이 total을 넘으면 전부 미확인으로 되돌린다.
  # 확인한 것을 다시 보여주는 쪽이, 못 본 실패를 삼키는 쪽보다 안전하다.
  [[ "$seen" =~ ^[0-9]+$ ]] || seen=0
  (( seen > total )) && seen=0
fi

if [[ "${1:-}" == "--ack" ]]; then
  printf '%s\n' "$total" > "$ACK"
  echo "[redmine] 실패 알림 ${total}건 확인 처리"
  exit 0
fi

pending=$(( total - seen ))
(( pending > 0 )) || exit 0

# 시각을 읽을 수 없는 줄은 숨기지 않는다. 기준 시각 계산이나 고르는 명령이 실패하면 전부 보여준다.
cutoff=$(TZ=Asia/Seoul date -d "$MAX_AGE_DAYS days ago" '+%F %T' 2>/dev/null) || cutoff=""
monthly_cutoff=$(TZ=Asia/Seoul date -d "$MONTHLY_MAX_AGE_DAYS days ago" '+%F %T' 2>/dev/null) || monthly_cutoff=""
recent=$(tail -n "$pending" "$LOG" | awk -v weekly="$cutoff" -v monthly="$monthly_cutoff" '
  { ts = $2 " " $3; cutoff = /월간 회의 페이지 생성 실패/ ? monthly : weekly }
  ts !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]$/ || ts >= cutoff') || recent=$(tail -n "$pending" "$LOG")
[[ -n "$recent" ]] || exit 0
pending=$(wc -l <<< "$recent")

printf '\033[1;31m[redmine] 미확인 주간보고 크론 실패 %d건\033[0m\n' "$pending"
sed 's/^/  /' <<< "$recent"
printf '  확인 처리: \033[1m%s --ack\033[0m\n' "$ROOT/scripts/redmine-alert.sh"
