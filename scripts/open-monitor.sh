#!/bin/zsh
# 잭슨의 모니터링 화면(대화, 상태, 워커)을 Orca 탭으로 연다. 이미 열려 있으면 그 탭을 앞으로 가져온다.
# 잭슨을 켜거나 끄지 않는다. 다른 설정으로 도는 앱의 화면을 보려면 ORCA_VOICE_CONFIG를 준다.
set -euo pipefail
ROOT=${0:A:h:h}
export ORCA_VOICE_CONFIG="${ORCA_VOICE_CONFIG:-$HOME/Library/Application Support/orca-voice/dev/jackson/config.json}"
[[ -f "$ORCA_VOICE_CONFIG" ]] || { echo "잭슨의 설정이 없습니다: $ORCA_VOICE_CONFIG" >&2; exit 1; }
source "$ROOT/scripts/node.sh"
find_node "$ORCA_VOICE_CONFIG"
exec "$NODE" "$ROOT/daemon/src/monitor/open.ts"
