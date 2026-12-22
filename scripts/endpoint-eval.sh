#!/bin/zsh
# 말끝 판단(Endpoint.swift)을 이미 있는 합성 음성으로 잰다. 소리를 내거나 앱을 띄우지 않는다.
#   scripts/endpoint-eval.sh [빌드 폴더]
set -euo pipefail
ROOT=${0:A:h:h}
DEV="$HOME/Library/Application Support/orca-voice/dev"
OUT="${1:-$ROOT/app/build/endpoint}"
mkdir -p "$OUT"
swiftc -O -o "$OUT/endpoint-eval" "$ROOT/app/Sources/OrcaVoice/Endpoint.swift" "$ROOT/app/testkit/endpoint/main.swift"
exec "$OUT/endpoint-eval" "$DEV"/spikes/stt/wav/*.wav "$DEV"/spikes/stt/wav2/[ab]*.wav "$DEV"/spikes/stt/wav3/*.wav \
  "$DEV"/voice-lab/out/design2/final/*-long*.wav "$DEV"/voice-lab/out/design2/final/*-s*.wav
