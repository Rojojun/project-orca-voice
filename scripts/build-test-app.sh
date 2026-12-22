#!/bin/zsh
# 시험용 앱을 dev/qwen-test-app/OrcaVoiceTest.app에 만든다. 설치된 OrcaVoice.app에는 쓰지 않고, 번들 ID도 다르다.
#   scripts/build-test-app.sh            빌드
#   scripts/build-test-app.sh selftest   빌드하지 않고 점검만 실행(음량 0, 단축키는 ctrl+shift+f19)
# ORCA_VOICE_TEST_OUT으로 다른 폴더를, ORCA_VOICE_TEST_ID로 다른 번들 ID를 쓸 수 있다.
set -euo pipefail
ROOT=${0:A:h:h}
OUT="${ORCA_VOICE_TEST_OUT:-$HOME/Library/Application Support/orca-voice/dev/qwen-test-app}"
APP="$OUT/OrcaVoiceTest.app"
ID="${ORCA_VOICE_TEST_ID:-dev.orcavoice.app.qwentest}"
[[ "$ID" == dev.orcavoice.app.*test* ]] || { echo "시험용 번들 ID가 아닙니다: $ID" >&2; exit 1; }

if [[ "${1:-}" == selftest ]]; then
  print -r -- '{"hotkey":"ctrl+shift+f19"}' > "$OUT/config.json"
  ORCA_VOICE_CONFIG="$OUT/config.json" exec "$APP/Contents/MacOS/OrcaVoice" --selftest --out "$OUT/selftest"
fi

INSTALLED="$HOME/Library/Application Support/orca-voice/OrcaVoice.app/Contents/MacOS/OrcaVoice"
mkdir -p "$OUT"
installed() { [[ -f "$INSTALLED" ]] && /usr/bin/shasum -a 256 "$INSTALLED" | cut -d ' ' -f 1 || echo "설치된 앱 없음"; }
before=$(installed)
swift build -c release --package-path "$ROOT/app" --scratch-path "$OUT/build"
BIN=$(swift build -c release --package-path "$ROOT/app" --scratch-path "$OUT/build" --show-bin-path)/OrcaVoice
mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/OrcaVoice.new"
mv -f "$APP/Contents/MacOS/OrcaVoice.new" "$APP/Contents/MacOS/OrcaVoice"
PLIST="$APP/Contents/Info.plist"
plutil -create xml1 "$PLIST"
for k v in CFBundleIdentifier $ID OrcaVoiceTestID $ID CFBundleName OrcaVoiceTest CFBundleExecutable OrcaVoice CFBundlePackageType APPL \
  CFBundleShortVersionString 0.1.0 CFBundleVersion 1 CFBundleDevelopmentRegion ko LSMinimumSystemVersion 26.0 \
  NSMicrophoneUsageDescription "시험용 앱입니다. 마이크를 쓰지 않습니다."; do
  plutil -insert "$k" -string "$v" "$PLIST"
done
plutil -insert LSUIElement -bool true "$PLIST"
"$ROOT/scripts/watcher-bundle.sh" "${BIN:h}/OrcaVoiceWatcher" "$APP" "$ID.watcher"
codesign --force --sign - --identifier "$ID" -r="designated => identifier \"$ID\"" "$APP"
codesign --verify --deep --strict "$APP"
after=$(installed)
[[ "$before" == "$after" ]] || { echo "설치된 앱이 바뀌었습니다" >&2; exit 1; }
echo "완료: $APP (설치된 앱은 그대로: $after)"
