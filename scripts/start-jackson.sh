#!/bin/zsh
# 써 볼 앱(dev/jackson의 고정 사본)을 켠다.
#   scripts/start-jackson.sh          켜기. 옛 앱이 떠 있으면 끝내도 되는지 먼저 묻는다
#   scripts/start-jackson.sh --check  켜지 않고 준비물만 검사
#   scripts/start-jackson.sh --back   이 앱을 끝내고 옛 앱(dev/mvp-trial)으로 되돌아간다
set -euo pipefail
HOME_DIR="$HOME/Library/Application Support/orca-voice"
JACKSON="$HOME_DIR/dev/jackson"
APP="$JACKSON/OrcaVoice.app"
BIN="$APP/Contents/MacOS/OrcaVoice"
TRIAL="$HOME_DIR/dev/mvp-trial"
source "${0:A:h}/node.sh"

# 떠 있는 OrcaVoice를 "번호 명령" 한 줄씩 낸다. 이름이 다른 시험용 앱(OrcaVoiceTest.app)은 뺀다.
running() {
  local pid cmd
  for pid in $(pgrep -x OrcaVoice || true); do
    cmd=$(ps -ww -o command= -p "$pid" || true)
    [[ "$cmd" == */OrcaVoice.app/Contents/MacOS/OrcaVoice* ]] && print -r -- "$pid $cmd"
  done
  return 0
}

# 메뉴의 "종료"처럼 정리하고 끝나게 한다. 강제로 끝내지 않는다.
stop() {
  kill -TERM "$1"
  for i in {1..100}; do
    kill -0 "$1" 2>/dev/null || return 0
    sleep 0.2
  done
  echo "20초가 지나도 끝나지 않았습니다. 메뉴 막대의 orca-voice 아이콘에서 직접 종료한 뒤 다시 실행하세요." >&2
  return 1
}

check() {
  local bad=0
  must() { if [[ -e "$2" ]]; then echo "있음  $1"; else echo "없음  $1: $2" >&2; bad=1; fi }
  must "앱" "$BIN"
  must "설정" "$JACKSON/config.json"
  must "데몬" "$JACKSON/daemon/src/main.ts"
  if ! codesign --verify --deep --strict "$APP"; then echo "서명이 맞지 않습니다" >&2; bad=1; else echo "맞음  앱의 서명"; fi
  (( bad == 0 )) || { echo "scripts/make-jackson.sh로 다시 만드세요(처음이면 scripts/install.sh)." >&2; return 1 }
  # 나머지는 데몬이 쓰는 설정을 데몬의 코드로 읽어 확인한다.
  find_node "$JACKSON/config.json" || return 1
  ORCA_VOICE_CONFIG="$JACKSON/config.json" "$NODE" "$JACKSON/scripts/check-jackson.ts"
}

case "${1:-}" in
  --check)
    check
    exit
    ;;
  --back)
    [[ -x "$TRIAL/scripts/run.sh" ]] || { echo "옛 앱의 사본이 없습니다: $TRIAL" >&2; exit 1; }
    # 감시자가 Orca를 켤 때 이 앱을 다시 띄우지 않게 먼저 적어 둔다. 옛 앱은 이 파일을 쓰지 않는다.
    find_node "$JACKSON/config.json"
    "$NODE" -e '
      const { readFileSync, writeFileSync, renameSync } = require("node:fs");
      const f = process.argv[1];
      let s;
      try { s = JSON.parse(readFileSync(f, "utf8")); } catch (e) { if (e.code === "ENOENT") process.exit(0); throw e; }
      if (s.follow !== true) process.exit(0);
      writeFileSync(`${f}.back`, JSON.stringify({ ...s, follow: false }), { mode: 0o600 });
      renameSync(`${f}.back`, f);
      console.log("\"Orca와 함께 켜고 끄기\"를 껐습니다. 로그인 항목까지 지우려면 시스템 설정 > 일반 > 로그인 항목에서 OrcaVoice를 끄세요.");
    ' "$HOME_DIR/orca-link.json"
    running | while read -r pid cmd; do
      [[ "$cmd" == "$BIN"* ]] || continue
      echo "써 볼 앱을 끝냅니다."
      stop "$pid"
    done
    exec "$TRIAL/scripts/run.sh" --project "$TRIAL"
    ;;
  "") ;;
  *)
    echo "알 수 없는 옵션: $1 (--check, --back)" >&2
    exit 2
    ;;
esac

check >/dev/null
apps=("${(@f)$(running)}")
for line in $apps; do
  [[ -n "$line" ]] || continue
  pid=${line%% *} cmd=${line#* }
  if [[ "$cmd" == "$BIN"* ]]; then
    echo "이미 켜져 있습니다. 메뉴 막대의 orca-voice 아이콘을 확인하세요."
    exit 0
  fi
  echo "다른 orca-voice가 켜져 있습니다. 같은 단축키를 쓰므로 함께 쓸 수 없습니다."
  echo "  $cmd (프로세스 $pid)"
  [[ -t 0 ]] || { echo "물어볼 터미널이 없어 아무것도 바꾸지 않았습니다. 터미널에서 실행하세요." >&2; exit 1; }
  read -r "answer?끝내고 새 앱을 켤까요? [y/N] "
  [[ "$answer" == [yY] ]] || { echo "그대로 두었습니다."; exit 0; }
  stop "$pid"
  echo "끝냈습니다. 되돌아가려면: scripts/start-jackson.sh --back"
done

# 마이크 권한이 터미널이 아니라 앱에 붙도록 open으로 띄운다.
open --env "ORCA_VOICE_CONFIG=$JACKSON/config.json" "$APP" --args --project "$JACKSON"
echo "켰습니다. 메뉴 막대의 아이콘에서 \"준비 중\"이 사라지면 ⌃⇧Space를 톡 누르고 말하세요."
echo "따라 해 볼 것: docs/user-check.md   기록: $JACKSON/data"
