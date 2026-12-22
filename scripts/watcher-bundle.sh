#!/bin/zsh
# 앱 번들 안에 감시자(OrcaVoiceWatcher.app)를 만들어 서명한다. build-app.sh와 build-test-app.sh가 부른다. 등록은 하지 않는다.
#   scripts/watcher-bundle.sh <감시자 실행 파일> <OrcaVoice.app 경로> <감시자 번들 ID>
set -euo pipefail
BIN="$1" APP="$2" ID="$3"
W="$APP/Contents/Library/LoginItems/OrcaVoiceWatcher.app"
mkdir -p "$W/Contents/MacOS"
cp "$BIN" "$W/Contents/MacOS/OrcaVoiceWatcher.new"
mv -f "$W/Contents/MacOS/OrcaVoiceWatcher.new" "$W/Contents/MacOS/OrcaVoiceWatcher"
PLIST="$W/Contents/Info.plist"
plutil -create xml1 "$PLIST"
for k v in CFBundleIdentifier "$ID" CFBundleName OrcaVoiceWatcher CFBundleDisplayName "OrcaVoice (Orca와 함께 켜기)" CFBundleExecutable OrcaVoiceWatcher \
  CFBundlePackageType APPL CFBundleShortVersionString 0.1.0 CFBundleVersion 1 CFBundleDevelopmentRegion ko LSMinimumSystemVersion 26.0; do
  plutil -insert "$k" -string "$v" "$PLIST"
done
plutil -insert LSBackgroundOnly -bool true "$PLIST"
xattr -cr "$W"
codesign --force --sign - --identifier "$ID" -r="designated => identifier \"$ID\"" "$W"
codesign --verify --strict "$W"
