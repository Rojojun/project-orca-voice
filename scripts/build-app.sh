#!/bin/zsh
# OrcaVoice.app을 만든다: swift build → 번들 → xattr -cr → 고정 요구사항으로 ad-hoc 서명 → 검사 → 설치
# Desktop 폴더의 동기화가 .app에 FinderInfo 속성을 붙이면 --strict 서명 검사가 실패한다.
# 그래서 동기화되지 않는 ~/Library/Application Support/orca-voice에 설치한다.
# 임시 폴더에서 서명과 검사를 마친 뒤 옮긴다. 임시 폴더는 지우지 않고 다음 빌드에서 다시 쓴다.
#   scripts/build-app.sh --stage-only   빌드하고 서명까지 검사하되 설치하지 않는다(ORCA_VOICE_STAGE로 폴더를 바꾼다)
set -euo pipefail
ROOT=${0:A:h:h}
DEST="$HOME/Library/Application Support/orca-voice/OrcaVoice.app"
STAGE="${ORCA_VOICE_STAGE:-$(getconf DARWIN_USER_TEMP_DIR)orca-voice-build}"
APP="$STAGE/OrcaVoice.app"
ID=dev.orcavoice.app
WATCHER=Contents/Library/LoginItems/OrcaVoiceWatcher.app

# 속성을 지우지 않고 있는 그대로 검사한다.
verify() {
  codesign --verify --deep --strict --verbose=2 "$1"
  codesign -d -r- "$1" 2>&1 | grep -F "designated => identifier \"$ID\""
}
if [[ "${1:-}" == "--verify" ]]; then  # 빌드하지 않고 지금 있는 번들만 검사
  verify "$DEST"
  exit 0
fi

swift build -c release --package-path "$ROOT/app"
BIN=$(swift build -c release --package-path "$ROOT/app" --show-bin-path)/OrcaVoice

mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/OrcaVoice"

PLIST="$APP/Contents/Info.plist"
cat > "$PLIST" <<'PL'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>dev.orcavoice.app</string>
  <key>CFBundleName</key><string>OrcaVoice</string>
  <key>CFBundleExecutable</key><string>OrcaVoice</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleDevelopmentRegion</key><string>ko</string>
  <key>LSMinimumSystemVersion</key><string>26.0</string>
  <key>LSUIElement</key><true/>
  <key>LSMultipleInstancesProhibited</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>단축키로 말씀하시는 동안 듣고 받아 적기 위해 마이크를 사용합니다. 녹음은 이 맥 안에서만 처리합니다.</string>
  <key>NSDesktopFolderUsageDescription</key><string>데스크탑 폴더 안에 있는 orca-voice의 음성 처리 프로그램을 실행하기 위해 필요합니다.</string>
</dict></plist>
PL
plutil -insert OrcaVoiceProjectDir -string "$ROOT" "$PLIST"
# 설정을 따로 쓰는 사본은 Finder에서 바로 열어도 그 설정으로 켜진다.
[[ -z "${ORCA_VOICE_APP_CONFIG:-}" ]] || plutil -insert OrcaVoiceConfig -string "$ORCA_VOICE_APP_CONFIG" "$PLIST"

xattr -cr "$APP"
"$ROOT/scripts/watcher-bundle.sh" "${BIN:h}/OrcaVoiceWatcher" "$APP" "$ID.watcher"  # 안쪽부터 서명한다.
codesign --force --sign - --identifier "$ID" -r="designated => identifier \"$ID\"" "$APP"
verify "$APP"  # 여기서 실패하면 설치본은 바뀌지 않는다.

if [[ "${1:-}" == "--stage-only" ]]; then
  echo "여기에 만들었습니다(기본 자리의 앱은 그대로): $APP"
  exit 0
fi

# 바꾸는 대상이 정확히 orca-voice/OrcaVoice.app이고 그 안에 링크가 없을 때에만 설치한다.
if [[ "${DEST:t}" != OrcaVoice.app || "${DEST:h:t}" != orca-voice ]]; then
  echo "설치 경로가 예상과 다릅니다: $DEST" >&2
  exit 1
fi
for p in "$DEST" "$DEST/Contents" "$DEST/Contents/MacOS" "$DEST/Contents/_CodeSignature" \
  "$DEST/Contents/Library" "$DEST/Contents/Library/LoginItems" "$DEST/$WATCHER" "$DEST/$WATCHER/Contents" "$DEST/$WATCHER/Contents/MacOS" \
  "$DEST/$WATCHER/Contents/_CodeSignature"; do
  [[ ! -L "$p" ]] || { echo "심볼릭 링크라서 설치하지 않습니다: $p" >&2; exit 1; }
done

# 실행 중인 앱의 파일에 덮어쓰면 그 앱이 죽을 수 있어, 새 파일을 만든 뒤 이름을 바꾼다.
# 새 파일을 모두 복사한 뒤에 바꾼다. 도중에 끊기면 빌드를 다시 실행한다.
FILES=(Contents/MacOS/OrcaVoice Contents/Info.plist Contents/_CodeSignature/CodeResources
  $WATCHER/Contents/MacOS/OrcaVoiceWatcher $WATCHER/Contents/Info.plist $WATCHER/Contents/_CodeSignature/CodeResources)
mkdir -p "$DEST/Contents/MacOS" "$DEST/Contents/_CodeSignature" "$DEST/$WATCHER/Contents/MacOS" "$DEST/$WATCHER/Contents/_CodeSignature"
for f in $FILES; do cp "$APP/$f" "$DEST/$f.new"; done
for f in $FILES; do mv -f "$DEST/$f.new" "$DEST/$f"; done

verify "$DEST"
echo "완료: $DEST"
