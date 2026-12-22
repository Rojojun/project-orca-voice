#!/bin/zsh
# 써 볼 앱의 고정 사본을 dev/jackson/에 만든다. 실행하지 않고, 로그인 항목도 등록하지 않는다.
#   scripts/make-jackson.sh               복사 → 빌드 → 서명과 준비물 검사
#   scripts/make-jackson.sh --if-changed  앞 사본과 소스가 같고 검사를 통과하면 만들지 않는다(install.sh가 쓴다)
# 새로 설정을 만들 때만 보는 환경 변수: ORCA_VOICE_BINS(실행 파일의 자리, JSON), ORCA_VOICE_TTS=system(유나로 말하기)
# 앱(소스와 OrcaVoice.app), 데몬, whisper, 저장한 말을 모두 복사하므로 이 폴더를 고쳐도 사본은 그대로다.
# 목소리 모델(dev/voice-lab)과 목소리 목록(dev/voices)은 커서 함께 쓴다.
# 다시 만들면 앞 사본의 소스는 지우지 않고 dev/jackson/old/<시각>/으로 옮긴다. config.json과 data/는 그대로 둔다.
set -euo pipefail
ROOT=${0:A:h:h}
JACKSON="$HOME/Library/Application Support/orca-voice/dev/jackson"
[[ "$ROOT" != "$JACKSON" ]] || { echo "사본 안에서는 만들지 않습니다. 원본 폴더의 scripts/make-jackson.sh를 쓰세요." >&2; exit 1; }
source "$ROOT/scripts/node.sh"
CONFIG="$JACKSON/config.json"
find_node "$CONFIG"

# 사본에 들어가는 것 전부의 해시. 빌드와 검사가 끝난 뒤에만 적는다.
STAMP="$JACKSON/source.sha256"
sources() {
  (cd "$ROOT" && find app/Package.swift app/Sources daemon/src daemon/package.json daemon/package-lock.json daemon/tsconfig.json scripts assets/phrases -type f ! -name .DS_Store -print0 |
    sort -z | xargs -0 /usr/bin/shasum -a 256 | /usr/bin/shasum -a 256 | cut -d ' ' -f 1)
}
NOW=$(sources)
if [[ "${1:-}" == --if-changed && -f "$STAMP" && "$(<"$STAMP")" == "$NOW" ]] && "$JACKSON/scripts/start-jackson.sh" --check; then
  echo "소스가 앞 사본과 같아 다시 만들지 않습니다."
  exit 0
fi
if pgrep -f "$JACKSON/OrcaVoice.app/Contents/MacOS/OrcaVoice" >/dev/null; then
  echo "써 볼 앱이 켜져 있습니다. 메뉴 막대에서 종료한 뒤 다시 하세요." >&2
  exit 1
fi

mkdir -p "$JACKSON/vendor"
OLD="$JACKSON/old/$(date +%Y%m%d-%H%M%S)"
for d in app daemon scripts; do
  [[ -d "$JACKSON/$d" ]] || continue
  mkdir -p "$OLD"
  mv "$JACKSON/$d" "$OLD/$d"
done

# cp -c는 APFS의 복제라 자리를 거의 쓰지 않는다. 원본의 링크(node_modules, vendor)는 따라가서 복사한다.
mkdir "$JACKSON/app" "$JACKSON/daemon"
cp -Rc "$ROOT/app/Package.swift" "$ROOT/app/Sources" "$JACKSON/app/"
[[ -d "$OLD/app/.build" ]] && mv "$OLD/app/.build" "$JACKSON/app/.build"
cp -Rc "$ROOT/daemon/src" "$ROOT/daemon/package.json" "$ROOT/daemon/package-lock.json" "$ROOT/daemon/tsconfig.json" "$JACKSON/daemon/"
cp -Rc "$ROOT/daemon/node_modules/" "$JACKSON/daemon/node_modules"
cp -Rc "$ROOT/scripts" "$JACKSON/scripts"
for d in whisper.cpp models; do
  [[ -e "$JACKSON/vendor/$d" ]] || cp -Rc "$ROOT/vendor/$d" "$JACKSON/vendor/$d"
done
mkdir -p "$JACKSON/vendor/phrases"
# 저장소에 든 잭슨의 말을 먼저 넣고, 이 맥에서 더 만든 것이 있으면 함께 넣는다. 없어도 앱이 쉬는 동안 만든다.
for d in "$ROOT/assets/phrases" "$ROOT/vendor/phrases"; do
  if [[ -d "$d" ]]; then cp -Rc "$d/" "$JACKSON/vendor/phrases/"; fi
done

if [[ ! -e "$CONFIG" ]]; then
  # 단축키와 실행 파일의 자리만 쓰던 설정에서 가져온다. 나머지는 지금의 기본값이다. 쓰던 설정은 고치지 않는다.
  "$NODE" -e '
    const { readFileSync, writeFileSync } = require("node:fs");
    const [from, to, dataDir] = process.argv.slice(1);
    let c = {};
    try { c = JSON.parse(readFileSync(from, "utf8")); } catch (e) { if (e.code !== "ENOENT") console.error(`쓰던 설정을 읽지 못해 기본값으로 만듭니다: ${e.message}`); }
    const bins = { ...c.bins, ...JSON.parse(process.env.ORCA_VOICE_BINS || "{}") };
    const tts = process.env.ORCA_VOICE_TTS === "system" ? { engine: "system" } : { engine: "qwen", voice: "jackson" };
    const mine = { ...(c.hotkey ? { hotkey: c.hotkey } : {}), ...(Object.keys(bins).length > 0 ? { bins } : {}), tts, dataDir };
    writeFileSync(to, JSON.stringify(mine, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  ' "$HOME/Library/Application Support/orca-voice/config.json" "$CONFIG" "$JACKSON/data"
fi

ORCA_VOICE_STAGE="$JACKSON" ORCA_VOICE_APP_CONFIG="$CONFIG" "$JACKSON/scripts/build-app.sh" --stage-only
"$JACKSON/scripts/start-jackson.sh" --check
print -r -- "$NOW" > "$STAMP"
echo "만들었습니다(실행하지 않음). 켜기: $ROOT/scripts/start-jackson.sh"
