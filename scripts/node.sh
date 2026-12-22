# 다른 스크립트가 source로 불러 쓴다. find_node [설정 파일]은 쓸 node의 경로를 NODE에 적는다.
# 차례: 환경 변수 NODE, 설정 파일의 bins.node, Homebrew, PATH. 앱은 설정 파일의 bins.node만 본다.
find_node() {
  local c
  if [[ -z "${NODE:-}" && -f "${1:-}" ]]; then
    c=$(/usr/bin/plutil -extract bins.node raw -o - "$1" 2>/dev/null) && NODE=${c/#\~\//$HOME/}
  fi
  [[ -n "${NODE:-}" && -x "$NODE" ]] || NODE=/opt/homebrew/bin/node
  [[ -x "$NODE" ]] || NODE=$(whence -p node || true)
  [[ -n "$NODE" ]] || { echo "node가 없습니다. Node 26 이상을 설치하세요." >&2; return 1; }
}
