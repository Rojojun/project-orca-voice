#!/bin/zsh
# 통과한 MVP의 고정 사본으로 앱을 띄운다. 개발 중인 daemon/의 변경에 영향을 받지 않는다.
set -euo pipefail
TRIAL="$HOME/Library/Application Support/orca-voice/dev/mvp-trial"
exec "$TRIAL/scripts/run.sh" --project "$TRIAL" "$@"
