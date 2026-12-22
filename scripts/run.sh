#!/bin/zsh
# 앱을 실행한다. 마이크 권한이 터미널이 아니라 앱에 붙도록 반드시 open으로 띄운다.
#   scripts/run.sh            데몬과 함께 실행
#   scripts/run.sh --measure  데몬 없이 단축키와 마이크 시간만 측정
set -euo pipefail
ROOT=${0:A:h:h}
APP="$HOME/Library/Application Support/orca-voice/OrcaVoice.app"

[[ -x "$APP/Contents/MacOS/OrcaVoice" ]] || "$ROOT/scripts/build-app.sh"

if pgrep -f "$APP/Contents/MacOS/OrcaVoice" >/dev/null; then
  echo "이미 실행 중입니다. 메뉴 막대의 orca-voice 아이콘에서 종료한 뒤 다시 실행하세요." >&2
  exit 1
fi

# 데몬이 쓰는 것을 먼저 갖춘다. 모두 이 프로젝트 폴더 안에만 만든다.
if [[ " $* " != *" --measure "* ]]; then
  if [[ ! -d "$ROOT/daemon/node_modules/@anthropic-ai/claude-agent-sdk" ]]; then
    echo "데몬의 의존성을 설치합니다."
    (cd "$ROOT/daemon" && npm ci --omit=optional --no-fund --no-audit)
  fi
  "$ROOT/scripts/setup.sh"
fi

ENVS=()
[[ -n "${ORCA_VOICE_CONFIG:-}" ]] && ENVS=(--env "ORCA_VOICE_CONFIG=${ORCA_VOICE_CONFIG:A}")
open "${ENVS[@]}" "$APP" --args "$@"
echo "실행했습니다. 메뉴 막대에 아이콘이 뜨고 \"준비 중\" 표시가 사라지면 ⌃⇧Space를 누른 채 말하세요."
echo "기록: ~/Library/Application Support/orca-voice/ (config.json의 dataDir를 바꿨다면 그 폴더)"
