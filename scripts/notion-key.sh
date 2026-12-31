# shellcheck shell=bash
# 래퍼가 함께 쓰는 NOTION_API_KEY 읽기 함수. 실행하지 않고 source로 읽는다.

# 서버의 키는 ~/.config/jhw-env/secrets.env에 모은다. 아직 옮기지 않은 서버에서도 돌도록 거기에 없으면 ~/.bashrc에서 찾는다.
# 파일을 source하거나 줄을 eval 하지 않는다 — 다른 서비스의 키가 함께 들어오고, 그 줄에 이어 붙은 명령까지
# 실행된다. 값만 잘라 대입한다.
# 값 문자 집합을 화이트리스트로 고정하지 않고 구분자(공백·세미콜론·따옴표)로 자른다 —
# 토큰 형식이 바뀌어도 값이 잘리지 않고, sed -E 없이 bash 파라미터 확장만 쓴다.
load_notion_key() {
  local file line value
  [[ -z "${NOTION_API_KEY:-}" ]] || return 0
  for file in "$HOME/.config/jhw-env/secrets.env" "$HOME/.bashrc"; do
    [[ -f "$file" ]] || continue
    line=$(grep -E '^[[:space:]]*export[[:space:]]+NOTION_API_KEY=' "$file" | tail -1 || true)
    value=${line#*NOTION_API_KEY=}   # = 뒤 전체
    # 따옴표로 감쌌으면 닫는 따옴표까지가 값이다 — 값 안의 세미콜론·공백을 보존한다.
    # 감싸지 않았으면 공백이나 세미콜론에서 자른다(주석·후속 명령 절단).
    case $value in
      \"*) value=${value#\"}; value=${value%%\"*} ;;
      \'*) value=${value#\'}; value=${value%%\'*} ;;
      *)  value=${value%%[[:space:]]*}; value=${value%%;*} ;;
    esac
    if [[ -n "$value" ]]; then
      export NOTION_API_KEY="$value"
      return 0
    fi
  done
  return 0
}
