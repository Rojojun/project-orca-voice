#!/bin/zsh
# 받은 폴더에서 한 번 실행하면 잭슨을 쓸 수 있게 만든다. 앱을 켜지는 않는다.
#   scripts/install.sh                      준비물 확인 → 받을 것 알리기 → 의존성 → 받아쓰기 → 목소리 → 앱 빌드
#   scripts/install.sh --check              준비물과 받을 것만 보여 주고 아무것도 바꾸지 않는다
#   scripts/install.sh --no-voice           목소리 모델을 받지 않는다. 시스템 음성(유나)으로 말한다
#   scripts/install.sh --yes                묻지 않고 진행한다. 터미널이 아니면 꼭 필요하다
#   scripts/install.sh --voice-model <폴더>  이미 받아 둔 목소리 모델을 복사해 쓴다
#   scripts/install.sh --stt-model <파일>    이미 받아 둔 받아쓰기 모델을 복사해 쓴다
# 여러 번 실행해도 된다. 이미 있는 것은 건너뛰고, 설정과 기록은 그대로 둔다. 전역에는 아무것도 설치하지 않는다.
# 쓰는 곳은 이 폴더의 vendor/와 daemon/node_modules, 그리고 ~/Library/Application Support/orca-voice/dev뿐이다.
set -euo pipefail
ROOT=${0:A:h:h}
DEV="$HOME/Library/Application Support/orca-voice/dev"
CONFIG="$DEV/jackson/config.json"
VENDOR=${ORCA_VOICE_VENDOR:-$ROOT/vendor}
LAB="$DEV/voice-lab"

STT_MODEL="$VENDOR/models/ggml-large-v3-turbo-q5_0.bin"
STT_SHA=394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2
VOICE_MODEL="$LAB/models/qwen3-0.6b-base-8bit"
VOICE_REPO=mlx-community/Qwen3-TTS-12Hz-0.6B-Base-8bit
VOICE_REVISION=50f45ef0047cde7e84c2ef04326acb8ada2436a7
VOICE_URL="https://huggingface.co/$VOICE_REPO/resolve/$VOICE_REVISION"
MLX_AUDIO=0.6.13

VOICE=1 YES= CHECK= FROM_VOICE= FROM_STT=
while (( $# )); do
  case "$1" in
    --check) CHECK=1 ;;
    --no-voice) VOICE= ;;
    --yes) YES=1 ;;
    --voice-model|--stt-model)
      [[ -n "${2:-}" && -e "$2" ]] || { echo "$1 뒤에 있는 경로를 적어 주세요: ${2:-}" >&2; exit 2; }
      if [[ "$1" == --voice-model ]]; then FROM_VOICE=${2:A}; else FROM_STT=${2:A}; fi
      shift ;;
    -h|--help) sed -n '2,10s/^# \{0,1\}//p' "$0"; exit 0 ;;
    *) echo "알 수 없는 옵션: $1 (--help)" >&2; exit 2 ;;
  esac
  shift
done

sha_ok() { [[ -f "$1" && "$(/usr/bin/shasum -a 256 "$1" | cut -d ' ' -f 1)" == "$2" ]] }
step() { echo; echo "== $1"; }

# ---- 1. 준비물 ----
problems=()
good() { echo "있음  $1"; }
need() { problems+=("$1"); echo "없음  $1"; }

step "준비물"
if [[ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]]; then good "Apple 칩"; else need "Apple 칩 맥이 필요합니다."; fi
MACOS=$(sw_vers -productVersion)
if (( ${MACOS%%.*} >= 26 )); then good "macOS $MACOS"; else need "macOS 26 이상이 필요합니다(지금 $MACOS)."; fi

source "$ROOT/scripts/node.sh"
if find_node "$CONFIG" 2>/dev/null && (( $("$NODE" -p 'process.versions.node.split(".")[0]') >= 26 )); then
  good "Node $("$NODE" --version) ($NODE)"
else
  need "Node 26 이상이 필요합니다. 예: brew install node. 다른 자리에 있으면 NODE=<경로>를 앞에 붙여 실행하세요."
fi
CLAUDE="$HOME/.local/bin/claude"
[[ -x "$CLAUDE" ]] || CLAUDE=$(whence -p claude || true)
if [[ -n "$CLAUDE" ]]; then good "Claude Code ($CLAUDE). 로그인했는지는 확인하지 않습니다"; else need "Claude Code가 필요합니다. https://code.claude.com 에서 설치하고 한 번 로그인하세요."; fi

SDK=$(xcrun --show-sdk-version 2>/dev/null || true)
if swift --version >/dev/null 2>&1 && [[ -n "$SDK" ]] && (( ${SDK%%.*} >= 26 )); then
  good "Swift와 macOS SDK $SDK"
else
  need "Swift와 macOS 26 이상의 SDK가 필요합니다. 예: xcode-select --install"
fi
have_whisper() { [[ -x "$VENDOR/whisper.cpp/build/bin/whisper-server" ]] }
if have_whisper; then good "받아쓰기 서버(빌드된 것)"
elif whence -p cmake >/dev/null; then good "cmake"
else need "cmake가 필요합니다. 예: brew install cmake"; fi

have_venv() { [[ -x "$LAB/venv/bin/python" && "$("$LAB/venv/bin/python" -I -B -c 'from importlib.metadata import version as v; print(v("mlx-audio"), v("mlx") == v("mlx-metal"))' 2>/dev/null)" == "$MLX_AUDIO True" ]] }
PYTHON=
if [[ -n "$VOICE" ]] && ! have_venv; then
  for p in "${ORCA_VOICE_PYTHON:-}" "$(whence -p python3.12 || true)" /opt/homebrew/bin/python3.12 /Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12 "$HOME/.local/bin/python3.12"; do
    [[ -n "$p" && -x "$p" ]] || continue
    "$p" -I -B -c 'import sys, platform, venv, ensurepip; sys.exit(sys.version_info[:2] != (3, 12) or platform.machine() != "arm64")' 2>/dev/null || continue
    PYTHON=$p
    break
  done
  if [[ -n "$PYTHON" ]]; then good "Python 3.12 ($PYTHON)"
  else need "목소리에 Python 3.12(arm64)가 필요합니다. 예: brew install python@3.12. 목소리 없이 쓰려면 --no-voice를 붙이세요."; fi
fi
if [[ "$(say -v '?')" == *Yuna*ko_KR* ]]; then good "시스템 음성 유나"; else echo "주의  시스템 음성 유나가 없습니다. 시스템 설정 > 손쉬운 사용 > 읽기 및 말하기에서 받을 수 있습니다."; fi
[[ -d /Applications/Orca.app ]] && good "Orca" || echo "주의  Orca가 없습니다. 대화는 되지만 Orca의 일은 하지 못합니다."

# ---- 2. 받을 것 ----
# 목록의 크기와 맞지 않는 파일만 모은다. SHA-256은 실제로 설치할 때 본다.
missing_model() {
  local sha size f
  while IFS=$'\t' read -r sha size f; do
    [[ -f "$VOICE_MODEL/$f" && "$(stat -f %z "$VOICE_MODEL/$f")" == "$size" ]] || print -r -- "$size"
  done < "$ROOT/scripts/voice-model.tsv"
}
have_modules() { [[ -f "$ROOT/daemon/node_modules/.package-lock.json" && -d "$ROOT/daemon/node_modules/@anthropic-ai/claude-agent-sdk" ]] }
total=0
get() { # <이름> <바이트> <곳>
  echo "받음  $1, 약 $(( ($2 + 500000) / 1000000 ))MB ← $3"
  (( total += $2 )) || true
}
have() { echo "있음  $1"; }

step "받을 것"
if have_modules; then have "데몬의 의존성"; else get "데몬의 의존성" 25000000 "registry.npmjs.org (daemon/package-lock.json)"; fi
if [[ -f "$STT_MODEL" ]]; then have "받아쓰기 모델"
elif [[ -n "$FROM_STT" ]]; then echo "복사  받아쓰기 모델 ← $FROM_STT"
else get "받아쓰기 모델(Whisper large-v3-turbo q5)" 574041195 "huggingface.co/ggerganov/whisper.cpp"; fi
if have_whisper; then have "받아쓰기 서버"; else get "whisper.cpp 소스(여기서 빌드한다)" 10000000 "github.com/ggml-org/whisper.cpp"; fi
if [[ -z "$VOICE" ]]; then
  echo "안 함 목소리 모델. 시스템 음성(유나)으로 말합니다"
else
  if have_venv; then have "목소리의 파이썬 환경"; else get "mlx-audio ${MLX_AUDIO}과 파이썬 패키지 60개" 170003121 "pypi.org (scripts/voice-requirements.txt)"; fi
  left=0; for n in $(missing_model); do (( left += n )); done
  if (( left == 0 )); then have "목소리 모델"
  elif [[ -n "$FROM_VOICE" ]]; then echo "복사  목소리 모델 ← $FROM_VOICE"
  else get "목소리 모델(Qwen3-TTS 0.6B)" $left "huggingface.co/$VOICE_REPO"; fi
fi
echo "모두 약 $(( (total + 500000) / 1000000 ))MB를 받습니다. 각각의 사용 조건은 README.md의 \"사용 조건\"에 있습니다."
FREE=$(( $(df -k "$HOME" | awk 'END {print $4}') / 1000000 ))
(( FREE >= 8 )) || echo "주의  디스크에 ${FREE}GB만 남았습니다. 8GB는 비워 두세요."

if (( $#problems )); then
  echo; echo "먼저 갖출 것이 있어 아무것도 바꾸지 않았습니다." >&2
  for p in $problems; do echo "  - $p" >&2; done
  exit 1
fi
[[ -z "$CHECK" ]] || { echo; echo "확인만 했습니다. 바꾼 것은 없습니다."; exit 0; }
if [[ -z "$YES" ]]; then
  [[ -t 0 ]] || { echo "물어볼 터미널이 없어 아무것도 바꾸지 않았습니다. 진행하려면 --yes를 붙이세요." >&2; exit 1; }
  read -r "answer?진행할까요? [y/N] "
  [[ "$answer" == [yY] ]] || { echo "아무것도 바꾸지 않았습니다."; exit 0; }
fi

# ---- 3. 데몬의 의존성 ----
step "데몬의 의존성"
if have_modules; then echo "이미 있습니다."
else (cd "$ROOT/daemon" && PATH="${NODE:h}:$PATH" npm ci --omit=optional --no-fund --no-audit); fi

# ---- 4. 받아쓰기 ----
step "받아쓰기"
if [[ -n "$FROM_STT" && ! -f "$STT_MODEL" ]]; then
  sha_ok "$FROM_STT" "$STT_SHA" || { echo "받아쓰기 모델이 이 앱이 쓰는 것과 다릅니다(SHA-256): $FROM_STT" >&2; exit 1; }
  mkdir -p "${STT_MODEL:h}"
  cp -c "$FROM_STT" "$STT_MODEL"   # APFS의 복제라 자리를 거의 쓰지 않는다
fi
"$ROOT/scripts/setup.sh"

# ---- 5. 목소리 ----
NEW_VOICE=
if [[ -n "$VOICE" ]]; then
  step "목소리: 파이썬 환경"
  if have_venv; then echo "이미 있습니다."
  else
    NEW_VOICE=1
    mkdir -p "$LAB"
    [[ -x "$LAB/venv/bin/python" ]] || "$PYTHON" -m venv "$LAB/venv"
    for list in voice-pip voice-requirements; do
      "$LAB/venv/bin/python" -I -m pip install --disable-pip-version-check --no-input --progress-bar off --quiet \
        --only-binary :all: --require-hashes -r "$ROOT/scripts/$list.txt"
    done
    # 모델을 올리지 않고, 데몬의 qwen_worker.py가 부르는 것이 있는지만 본다.
    "$LAB/venv/bin/python" -I -c 'import mlx.core, numpy; from mlx_audio.tts.utils import load_model; from mlx_audio.utils import load_audio'
    have_venv || { echo "파이썬 환경을 만들지 못했습니다: $LAB/venv" >&2; exit 1; }
    echo "만들었습니다: $LAB/venv"
  fi

  step "목소리: 모델"
  while IFS=$'\t' read -r sha size f; do
    to="$VOICE_MODEL/$f"
    if sha_ok "$to" "$sha"; then echo "$f: 이미 있고 SHA-256이 맞습니다."; continue; fi
    NEW_VOICE=1
    mkdir -p "${to:h}"
    if [[ -n "$FROM_VOICE" ]]; then
      cp -c "$FROM_VOICE/$f" "$to.part"
    elif ! sha_ok "$to.part" "$sha"; then   # 끊겼던 것은 이어 받는다
      echo "$f: 받는 중"
      /usr/bin/curl -fL --retry 3 -C - --no-progress-meter -o "$to.part" "$VOICE_URL/$f"
    fi
    if ! sha_ok "$to.part" "$sha"; then
      mv -f "$to.part" "$to.bad"
      echo "$f: SHA-256이 달라 쓰지 않습니다($to.bad). 다시 실행하면 새로 받습니다." >&2
      exit 1
    fi
    mv -f "$to.part" "$to"
    echo "$f: 됐습니다. SHA-256 확인됨."
  done < "$ROOT/scripts/voice-model.tsv"

  step "목소리: 기준 음성"
  mkdir -p "$DEV/voices"
  for f in "$ROOT"/assets/voices/*; do
    [[ -e "$DEV/voices/${f:t}" ]] || { cp "$f" "$DEV/voices/${f:t}"; echo "더함  ${f:t}"; }
  done
  echo "있음  $DEV/voices"
fi

# ---- 6. 앱 ----
step "앱"
# 기본 자리가 아닌 곳에 있는 것만 새 설정에 적는다. 이미 있는 설정은 고치지 않는다.
typeset -A bins
[[ "$NODE" == /opt/homebrew/bin/node ]] || bins[node]=$NODE
[[ "$CLAUDE" == "$HOME/.local/bin/claude" ]] || bins[claude]=$CLAUDE
GH=$(whence -p gh || true)
[[ -z "$GH" || "$GH" == /opt/homebrew/bin/gh ]] || bins[gh]=$GH
export NODE ORCA_VOICE_BINS="$("$NODE" -e 'const a = process.argv.slice(1), o = {}; for (let i = 0; i < a.length; i += 2) o[a[i]] = a[i + 1]; console.log(JSON.stringify(o))' "${(@kv)bins}")"
[[ -n "$VOICE" ]] || export ORCA_VOICE_TTS=system

# --no-voice로 만든 설정은 유나로 적혀 있다. 이번에 목소리를 새로 갖췄으면 잭슨으로 바꾼다. 사용자가 더 적은 것이 있으면 두고 알린다.
if [[ -n "$NEW_VOICE" && -f "$CONFIG" ]]; then
  "$NODE" -e '
    const { readFileSync, renameSync, statSync, writeFileSync } = require("node:fs");
    const f = process.argv[1], c = JSON.parse(readFileSync(f, "utf8"));
    if (c.tts?.engine !== "system") process.exit(0);
    if (Object.keys(c.tts).length > 1) { console.log("설정에 시스템 음성이 골라져 있어 그대로 둡니다. 잭슨으로 바꾸려면 메뉴의 목소리에서 고르세요."); process.exit(0); }
    c.tts = { engine: "qwen", voice: "jackson" };
    writeFileSync(`${f}.new`, JSON.stringify(c, null, 2) + "\n", { mode: statSync(f).mode });
    renameSync(`${f}.new`, f);
    console.log("설정의 목소리를 유나에서 잭슨으로 바꿨습니다.");
  ' "$CONFIG"
fi
"$ROOT/scripts/make-jackson.sh" --if-changed

echo
echo "끝났습니다. 켜기: scripts/start-jackson.sh   처음이면: docs/user-check.md"
