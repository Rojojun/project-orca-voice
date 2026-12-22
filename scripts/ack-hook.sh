#!/bin/zsh
# Claude Code UserPromptSubmit hook: 맥락에 맞을 때만 짧은 맞장구를 뒤에서 재생한다.
# 오케스트레이터 터미널에서만 소리를 낸다. 출력은 없고 언제나 0으로 끝난다.
# 앞 대화의 맥락: dev/speak/ack/mode에 Claude가 답을 마칠 때 적는다. off면 다음 말에는 치지 않는다(한 번만 유효).
# 그 터미널의 번호(ORCA_TERMINAL_HANDLE)는 dev/speak/ack/terminal에 한 줄로 적는다. 파일이 없으면 소리를 내지 않는다.
D="$HOME/Library/Application Support/orca-voice/dev/speak/ack"
[[ -n "$ORCA_TERMINAL_HANDLE" && -f "$D/terminal" && "$ORCA_TERMINAL_HANDLE" == "$(<"$D/terminal")" ]] || exit 0
mode=on; [[ -f "$D/mode" ]] && mode=$(<"$D/mode")
PY=/opt/homebrew/bin/python3; [[ -x $PY ]] || PY=/usr/bin/python3   # brew 쪽이 약 60ms 빠르다
"$PY" -I -S "${0:A:h}/ack-decide.py" "$mode" 2>/dev/null; r=$?; (( r > 1 )) && exit 0
print -r -- on > "$D/mode"; PLAY=${ACK_PLAY:-/usr/bin/afplay}
V=$(<"$D/../../voices/current"); f=("$D/$V/fast/"{0,1,3}.wav); f=($^f(N)); (( $#f )) || f=("$D/$V/"{0,1,3}.wav(N)); (( $#f )) || exit 0
[[ -n "$ACK_DRY" ]] && { echo "ack=$(( r == 0 ))"; exit 0; }
print -r -- $$ > "$D/turn"
{ (( r == 0 )) && "$PLAY" "${f[RANDOM % $#f + 1]}"
  # 답이 늦으면 일하는 중임을 알리는 한마디를 잇는다. 말하기가 시작되거나 새 말이 오면 멈춘다.
  i=0; for w in 2.5 6 8; do sleep $w
    [[ "$(<"$D/turn")" == $$ && ! "$D/../spoken" -nt "$D/turn" ]] || break
    g="$D/$V/fast/w$i.wav"; [[ -f "$g" ]] && "$PLAY" "$g"; (( i++ )); done
} </dev/null >/dev/null 2>&1 &!
exit 0
