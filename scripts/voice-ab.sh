#!/bin/zsh
# 같은 문장을 유나, Qwen3 Sohee 순서로 재생한다.
cd "$HOME/Library/Application Support/orca-voice/dev/voice-ab" || exit 1
for i in 0 1 2 3; do afplay yuna$i.wav; sleep 0.5; afplay qwen$i.wav; sleep 0.9; done
