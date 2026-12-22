#!/bin/zsh
# start-jackson.sh를 가짜 집(HOME)과 가짜 앱으로 돌린다. 사용자의 앱은 보지도 끝내지도 않는다. start.sh <start-jackson.sh> <새 폴더>
set -u; S=${1:A}; H=${2:A}; B="$H/Library/Application Support/orca-voice"; J="$B/dev/jackson"; mkdir -p "$H/bin" "$J/daemon/src" "$J/scripts" "$B/dev/mvp-trial/scripts" "$B/OrcaVoice.app/Contents/MacOS" "$J/OrcaVoice.app/Contents/MacOS"
print '{}' > "$J/config.json"; : > "$J/daemon/src/main.ts"; : > "$J/scripts/check-jackson.ts"; : > "$H/pids"
# TERM을 받아야 끝나는 가짜 앱. 고집 앱은 TERM을 무시한다.
cat > "$H/app.c" <<'C'
#include <signal.h>
#include <stdlib.h>
#include <unistd.h>
int main(int c, char **v) { if (getenv("STUBBORN")) signal(SIGTERM, SIG_IGN); sleep(90); return 0; }
C
cc -o "$H/fake" "$H/app.c"; for a in "$B" "$J"; do cp "$H/fake" "$a/OrcaVoice.app/Contents/MacOS/OrcaVoice"; done
put() { print -r -- "#!/bin/sh
$2" > "$1"; chmod +x "$1"; }
put "$H/bin/pgrep" "cat '$H/pids'"; put "$H/bin/open" "echo \"\$@\" >> '$H/opened'"; put "$H/bin/codesign" "exit 0"; put "$B/dev/mvp-trial/scripts/run.sh" "echo \"옛 앱 \$@\" >> '$H/opened'"
go() { : > "$H/opened"; HOME=$H PATH="$H/bin:/usr/bin:/bin" "$@"; }
show() { sleep 0.3; print -r -- "$1 | 옛 앱 $(kill -0 $OLD 2>/dev/null && echo 살아 있음 || echo 끝남) | 켠 것: $(sed "s#$H#~#g" "$H/opened" | tr '\n' ' ')"; }
"$B/OrcaVoice.app/Contents/MacOS/OrcaVoice" --project x & OLD=$!; print $OLD > "$H/pids"; sleep 0.2
go $S < /dev/null > /dev/null 2>&1; show "입력 없음(종료 $?)"
ask() { go /usr/bin/expect -c "set timeout 30; spawn $S; expect \"y/N\"; $1; expect eof" > /dev/null 2>&1; }
ask 'send "\r"'; show "빈 답"; ask 'send "n\r"'; show "n"; ask 'send "네\r"'; show "네"; ask 'send "\004"'; show "Ctrl+D"; ask 'send "\003"'; show "Ctrl+C"; ask 'send "y\r"'; show "y"
"$J/OrcaVoice.app/Contents/MacOS/OrcaVoice" & NEW=$!; print $NEW > "$H/pids"; print '{"follow":true,"args":["a"],"config":"/c"}' > "$B/orca-link.json"; sleep 0.2
go $S --back < /dev/null > "$H/back.txt" 2>&1; print -r -- "--back(종료 $?) | 새 앱 $(kill -0 $NEW 2>/dev/null && echo 살아 있음 || echo 끝남) | $(cat "$H/opened" | sed "s#$H#~#g") | $(cat "$B/orca-link.json")"
STUBBORN=1 "$B/OrcaVoice.app/Contents/MacOS/OrcaVoice" & OLD=$!; print $OLD > "$H/pids"; sleep 0.2; ask 'send "y\r"'; show "y인데 20초 동안 끝나지 않는 앱"; kill -KILL $OLD
