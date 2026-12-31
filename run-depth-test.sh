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

# depth 비교 테스트는 AI 요약이 필수
export AI_SUMMARIZE=1
export PATH="/home/jhw/.nvm/versions/node/v24.12.0/bin:/home/jhw/.local/bin:$PATH"
node "$ROOT/scripts/depth-test.js" "$@"
