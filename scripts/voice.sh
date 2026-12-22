#!/bin/zsh
# 목소리 고르기: scripts/voice.sh            목록
#                scripts/voice.sh calm_f     바꾸기
V="$HOME/Library/Application Support/orca-voice/dev/voices"
ids=(jackson friendly_m calm_m calm_f bright_f sohee); names=("잭슨" "친근한 남성" "차분한 남성" "차분한 여성" "밝은 여성" "Sohee")
if [[ "$1" == speed ]]; then   # scripts/voice.sh speed 1.2 (0.8~1.6, 음 높이는 그대로)
  [[ "$2" =~ '^(0\.[89][0-9]?|1(\.[0-5][0-9]?|\.60?)?)$' ]] || { echo "0.8에서 1.6 사이로 적어 주세요." >&2; exit 1; }
  print -r -- "$2" > "$V/speed"; echo "속도 $2배"; exit 0
fi
if [[ -n "$1" ]]; then (( ${ids[(Ie)$1]} )) || { echo "없는 목소리: $1" >&2; exit 1; }; print -r -- "$1" > "$V/current"; fi
for i in {1..6}; do [[ "$(<"$V/current")" == "$ids[i]" ]] && m="●" || m=" "; echo "$m $ids[i]  $names[i]"; done
echo "  속도 $(<"$V/speed")배"
