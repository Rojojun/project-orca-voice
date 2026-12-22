#!/bin/zsh
# 표준 입력의 글을 고른 목소리(dev/voices/current)로 읽는다. 서버가 없으면 띄운다(메모리 약 2~4GB).
#   echo "안녕하세요" | scripts/speak.sh        scripts/speak.sh --stop
D="$HOME/Library/Application Support/orca-voice/dev/speak"; L="$HOME/Library/Application Support/orca-voice/dev/voice-lab"
LOCK="$HOME/Library/Application Support/orca-voice/dev/tts.lock"
alive() { [[ -f "$D/pid" ]] && ps -p "$(<"$D/pid")" -o command= 2>/dev/null | grep -qF "$D/server.py"; }
if [[ "$1" == --stop ]]; then p=$(<"$D/pid"); alive && kill "$p" && { for i in {1..50}; do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done; } && echo "음성 서버를 종료했습니다."
  [[ "$(cat "$LOCK.pid" 2>/dev/null)" == "$p" ]] && { rm -f "$LOCK.pid"; rmdir "$LOCK"; }; exit 0; fi
HOLD=; TRIES=16; [[ "$1" == --hold ]] && { HOLD=1; TRIES=170; TEXT="네."; } || TEXT=$(cat)   # --hold: 서버를 계속 띄워 둔다. --stop으로 푼다
if [[ "$1" == --ack ]]; then   # 미리 만든 맞장구 하나를 바로 재생
  f=("$D"/ack/"$(<"$D/../voices/current")"/*.wav(N)); (( $#f )) && exec afplay "${f[RANDOM % $#f + 1]}"; exit 0
fi
if ! alive; then
  # TTS 모델은 한 번에 하나만 적재한다(SoT A10). 8초 안에 차례가 오지 않으면 유나로 말한다.
  got=; for i in {1..$TRIES}; do
    mkdir "$LOCK" 2>/dev/null && { got=1; echo $$ > "$LOCK.pid"; break; }
    # 주인이 죽은 잠금이면 푼다. 주인을 모르는 잠금은 건드리지 않는다.
    o=$(cat "$LOCK.pid" 2>/dev/null); [[ -n "$o" ]] && ! kill -0 "$o" 2>/dev/null && rm -f "$LOCK.pid" && rmdir "$LOCK" 2>/dev/null
    sleep 0.5
  done
  [[ -n "$got" ]] || { [[ -n "$HOLD" ]] && { echo "차례를 얻지 못했습니다."; exit 1; }; : > "$D/spoken"; print -r -- "$TEXT" | say -v Yuna; echo "다른 작업이 모델을 쓰고 있어 유나로 말했습니다."; exit 0; }
  [[ -n "$HOLD" ]] || trap 'kill "$(<"$D/pid")" 2>/dev/null; rm -f "$LOCK.pid"; rmdir "$LOCK" 2>/dev/null' EXIT INT TERM HUP
  rm -f "$D/s.sock"
  nohup "$L/venv/bin/python" -I "$D/server.py" "$D" "$L/models/qwen3-0.6b-base-8bit" > "$D/server.log" 2>&1 < /dev/null &!
  echo $! > "$D/pid"; [[ -n "$HOLD" ]] && echo $! > "$LOCK.pid"
fi
for i in {1..80}; do [[ -S "$D/s.sock" ]] && break; alive || { tail -5 "$D/server.log" >&2; exit 1; }; sleep 0.5; done
[[ -n "$HOLD" ]] && { echo "잭슨이 대기합니다."; exit 0; }
: > "$D/spoken"   # 기다리는 동안의 한마디를 멈추게 한다
print -r -- "$TEXT" | "$L/venv/bin/python" -I "$D/say.py"
