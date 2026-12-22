#!/bin/zsh
# Qwen 목소리(기본: 잭슨)를 쓰는 사본으로 앱을 띄운다. 켜져 있는 앱은 먼저 메뉴 막대에서 끈다.
#   scripts/try-qwen-app.sh               실행
#   scripts/try-qwen-app.sh --check       띄우지 않고 쓸 설정만 확인
# 설정은 이 사본의 config.json을 쓴다. 처음 한 번 사용자의 config.json을 읽어 만들고, 원래 파일은 고치지 않는다.
# 목소리는 메뉴 막대의 "목소리"에서 고른다(이 파일에 저장된다). 유나로 돌아가려면 tts를 {"engine":"system","voice":"auto"}로 고친다.
set -euo pipefail
TRIAL=${0:A:h:h}
export ORCA_VOICE_CONFIG="${ORCA_VOICE_CONFIG:-$TRIAL/config.json}"
USER_CONFIG="$HOME/Library/Application Support/orca-voice/config.json"
if [[ ! -e "$ORCA_VOICE_CONFIG" ]]; then
  /opt/homebrew/bin/node -e '
    const { readFileSync, writeFileSync, existsSync } = require("node:fs");
    const [from, to] = process.argv.slice(1);
    let c = {};
    try { if (existsSync(from)) c = JSON.parse(readFileSync(from, "utf8")); } catch (e) { console.error(`기존 설정을 읽지 못해 기본값으로 만듭니다: ${e.message}`); }
    c.tts = { engine: "qwen", voice: "jackson" };
    writeFileSync(to, JSON.stringify(c, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  ' "$USER_CONFIG" "$ORCA_VOICE_CONFIG"
fi
if [[ "${1:-}" == "--check" ]]; then
  cd "$TRIAL/daemon"
  exec /opt/homebrew/bin/node -e '
    import("./src/config.ts").then(({ loadConfig }) => {
      const { existsSync } = require("node:fs");
      const c = loadConfig();
      console.log(JSON.stringify({ config: process.env.ORCA_VOICE_CONFIG, tts: c.tts, qwen: c.qwen, dataDir: c.dataDir, python: existsSync(c.qwen.python), model: existsSync(c.qwen.model), voices: existsSync(c.qwen.voices) }, null, 2));
    });'
fi
exec "$TRIAL/scripts/run.sh" --project "$TRIAL" "$@"
