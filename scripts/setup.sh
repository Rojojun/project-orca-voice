#!/bin/zsh
# whisper.cpp와 한국어 인식 모델을 vendor/에 준비한다. 전역 설치는 하지 않는다. 여러 번 실행해도 된다.
# 이미 있고 확인을 통과한 것은 다시 받거나 빌드하지 않는다.
#
# 시험용 환경 변수: ORCA_VOICE_VENDOR(받을 폴더), ORCA_VOICE_MODEL_URL, ORCA_VOICE_SOURCE_URL
set -euo pipefail
ROOT=${0:A:h:h}
VENDOR=${ORCA_VOICE_VENDOR:-$ROOT/vendor}

VERSION=v1.9.6
SOURCE_URL=${ORCA_VOICE_SOURCE_URL:-https://github.com/ggml-org/whisper.cpp/archive/refs/tags/$VERSION.tar.gz}
SOURCE_SHA=7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445
MODEL=ggml-large-v3-turbo-q5_0.bin
MODEL_URL=${ORCA_VOICE_MODEL_URL:-https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$MODEL}
MODEL_SHA=394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2

SRC="$VENDOR/whisper.cpp"
BUILD="$SRC/build-arm64"
BUILT="$BUILD/bin/whisper-server"
STAMP="$BUILD/orca-voice-version"        # 빌드가 끝난 뒤에만 생긴다
SERVER="$SRC/build/bin/whisper-server"   # 설정(config.ts)이 쓰는 경로. BUILT를 가리키는 링크다.

# cmake가 x86_64이면 그대로 빌드한 서버도 x86_64가 되어 Rosetta로 돈다. 그래서 구조를 정해 주고 확인한다.
arm64() { [[ -x "$1" && "$(/usr/bin/lipo -archs "$1" 2>/dev/null)" == arm64 ]] }

sha_ok() { [[ -f "$1" && "$(/usr/bin/shasum -a 256 "$1" | cut -d ' ' -f 1)" == "$2" ]] }

# 임시 이름으로 받고, SHA-256이 맞을 때만 제 이름으로 옮긴다.
fetch() { # <이름> <URL> <SHA-256> <저장할 파일>
  if sha_ok "$4" "$3"; then
    echo "$1: 이미 있고 SHA-256이 맞습니다. 받지 않습니다."
    return
  fi
  [[ -f "$4" ]] && echo "$1: 있는 파일의 SHA-256이 달라 다시 받습니다."
  echo "$1: 받는 중 $2"
  /usr/bin/curl -fL --retry 3 --no-progress-meter -o "$4.part" "$2"
  if ! sha_ok "$4.part" "$3"; then
    echo "$1: 받은 파일의 SHA-256이 다릅니다. 쓰지 않습니다: $4.part" >&2
    exit 1
  fi
  mv -f "$4.part" "$4"
  echo "$1: 받았습니다. SHA-256 확인됨."
}

mkdir -p "$VENDOR/models" "$VENDOR/downloads" "$SRC"
fetch "모델" "$MODEL_URL" "$MODEL_SHA" "$VENDOR/models/$MODEL"

if arm64 "$BUILT" && [[ -f "$STAMP" && "$(<"$STAMP")" == "$VERSION" ]]; then
  echo "whisper-server: $VERSION 이 이미 있습니다. 빌드하지 않습니다."
else
  for tool in cmake make c++; do
    command -v $tool >/dev/null || { echo "$tool 이 필요합니다. 설치한 뒤 다시 실행하세요." >&2; exit 1 }
  done
  TARBALL="$VENDOR/downloads/whisper.cpp-$VERSION.tar.gz"
  fetch "whisper.cpp 소스" "$SOURCE_URL" "$SOURCE_SHA" "$TARBALL"
  tar xzf "$TARBALL" -C "$SRC" --strip-components=1
  echo "whisper-server: 빌드 중 (기록: $VENDOR/downloads/build.log)"
  {
    cmake -S "$SRC" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF \
      -DCMAKE_OSX_ARCHITECTURES=arm64 -DGGML_NATIVE=OFF &&
      cmake --build "$BUILD" --target whisper-server -j 8
  } >"$VENDOR/downloads/build.log" 2>&1 || { tail -20 "$VENDOR/downloads/build.log" >&2; exit 1 }
  arm64 "$BUILT" || { echo "whisper-server가 arm64로 빌드되지 않았습니다: $BUILT" >&2; exit 1 }
  echo $VERSION >"$STAMP"
fi
"$BUILT" --help >/dev/null 2>&1 || { echo "whisper-server가 실행되지 않습니다: $BUILT" >&2; exit 1 }

# 확인이 끝난 서버로 한 번에 바꾼다. 이미 돌고 있는 서버는 영향을 받지 않는다. 예전 파일은 이름을 바꿔 남긴다.
LINK=../../build-arm64/bin/whisper-server
if [[ "$(readlink "$SERVER" || true)" != "$LINK" ]]; then
  mkdir -p "${SERVER:h}"
  [[ -f "$SERVER" && ! -L "$SERVER" ]] && ln -f "$SERVER" "$SERVER.old"
  ln -sfn "$LINK" "$SERVER.new"
  mv -f "$SERVER.new" "$SERVER"
fi
echo "준비됐습니다: $SERVER"
