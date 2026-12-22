# Orca-voic

Orca 옆에서 도는 음성 비서다. 단축키를 톡 누르고 말하면 이 맥에서 받아 적고, Claude가 답을 정하고, Orca-Voice의 목소리로 말한다. Orca의 상태를 알려 주고, 워커를 띄우고, 그림을 그려 준다. 삭제, push, 바깥 접속은 말로 승인해야만 한다.

처음 써 보는 것이라면 [docs/user-check.md](docs/user-check.md)를 먼저 본다. 10분이면 된다.

> **주의: 워커의 안전 점검은 끝나지 않았다(2026-12-23).** Orca-Voice이 띄우는 워커는 샌드박스 안에서 돈다. 두 번의 채점에서 빠져나가는 길이 나와 모두 불합격이었고, 그 길들을 막은 지금의 코드는 자체 시험만 통과했을 뿐 다시 채점하지 못했다. 중요한 저장소는 맡기지 말고, 워커가 고친 폴더에서는 `git status`를 포함한 git 명령을 치기 전에 바뀐 것을 먼저 살핀다. 자세한 것은 [reviews/060-r3.md](reviews/060-r3.md)와 [docs/progress/stage6.md](docs/progress/stage6.md)에 있다.

## 필요한 것

| 무엇 | 없으면 |
|---|---|
| Apple 칩 맥, macOS 26 이상 | 쓸 수 없다 |
| Node 26 이상 | `brew install node` |
| Claude Code, 로그인까지 | [code.claude.com](https://code.claude.com)에서 설치하고 `claude`를 한 번 실행한다 |
| Swift와 macOS 26 이상의 SDK | `xcode-select --install` |
| cmake | `brew install cmake`. 받아쓰기 서버를 처음 빌드할 때만 쓴다 |
| Python 3.12(arm64) | `brew install python@3.12`. 목소리 모델에만 쓴다. `--no-voice`면 없어도 된다 |
| Orca | 대화는 되고 Orca의 일만 못 한다 |
| 디스크 8GB | |

## 설치

받은 폴더에서 하나만 실행한다.

```sh
scripts/install.sh --check   # 준비물과 받을 것만 본다. 아무것도 바꾸지 않는다
scripts/install.sh           # 받을 양과 곳을 알리고, y라고 답하면 설치한다
```

준비물 확인, 데몬의 의존성, 받아쓰기, 목소리, 앱 빌드를 차례로 한다. 앱을 켜지는 않는다.

| 받는 것 | 크기 | 받는 곳 | 두는 곳 |
|---|---|---|---|
| 데몬의 의존성 | 약 25MB | registry.npmjs.org | `daemon/node_modules` |
| 받아쓰기 모델(Whisper large-v3-turbo q5) | 574MB | huggingface.co/ggerganov/whisper.cpp | `vendor/models` |
| whisper.cpp 1.9.6 소스 | 약 10MB | github.com/ggml-org/whisper.cpp | `vendor/whisper.cpp`(여기서 빌드) |
| mlx-audio 0.6.13과 파이썬 패키지 | 약 170MB | pypi.org | `…/dev/voice-lab/venv` |
| 목소리 모델(Qwen3-TTS 0.6B Base 8비트) | 1,991MB | huggingface.co/mlx-community | `…/dev/voice-lab/models` |

`…`는 `~/Library/Application Support/orca-voice`다. 앱은 `…/dev/jackson`에 만든다. 전역에는 아무것도 설치하지 않는다. 모델, whisper.cpp, 파이썬 패키지는 SHA-256이 맞을 때만 쓴다.

- **목소리 없이**: `scripts/install.sh --no-voice`. 목소리의 2.2GB를 받지 않고 시스템 음성(유나)으로 말한다. 나중에 `scripts/install.sh`를 다시 실행하면 목소리를 더하고 Orca-Voice으로 바꾼다.
- **다시 실행해도 된다.** 있는 것은 건너뛰고, 끊긴 목소리 모델은 이어 받고, 설정과 기록은 그대로 둔다. 소스가 바뀌었으면 앱을 다시 만든다. 그때는 앱을 먼저 종료한다.
- **이미 받은 모델이 있으면** `--voice-model <폴더>`, `--stt-model <파일>`로 가리킨다. 복사해 쓴다.
- **터미널이 아닌 곳에서는** `--yes`를 붙인다.

앱은 이 폴더와 따로 있는 사본이라, 코드를 고쳐도 쓰는 앱은 바뀌지 않는다. 고친 것을 쓰려면 `scripts/make-jackson.sh`를 실행한다. 앞 사본의 소스는 `…/dev/jackson/old/`로 옮긴다.

## 켜기와 끄기

```sh
scripts/start-jackson.sh           # 켜기
scripts/start-jackson.sh --check   # 켜지 않고 준비물만 검사
```

옛 앱이 켜져 있으면 끝내도 되는지 묻는다. `y`라고 답할 때만 끝낸다. 메뉴 막대의 아이콘에서 "준비 중"이 사라지면 쓸 수 있다.

- **톡 눌러 말하기**: `⌃⇧Space`(control + shift + space)를 톡 누르고 말한다. 말을 마치면 1.8초쯤 뒤에 저절로 알아듣는다. 다시 톡 누르면 바로 마친다.
- **길게 눌러 말하기**: 누른 채 말하고 뗀다. 주변이 시끄러울 때 좋다. **승인할 때는 이것만 쓴다.**
- **멈추기**: Orca-Voice이 말하거나 생각하는 중에 톡 누른다.
- **끄기**: 메뉴 막대의 아이콘 > 종료.

**Orca와 함께 켜고 끄기.** 처음 켰을 때 이 기능을 말로 알리고, 그 말을 끝까지 들려준 뒤에 로그인 항목으로 등록한다. 도중에 말하거나 멈추면 등록하지 않고 다음에 켤 때 다시 알린다. 메뉴의 "Orca와 함께 켜고 끄기"에서 언제든 끈다.

## 권한

| 창 | 이유 | 할 일 |
|---|---|---|
| 마이크 | 단축키를 누른 뒤에만 듣는다 | 허용 |
| 로그인 항목(배경 항목) 알림 | Orca와 함께 켜고 끄려고 등록했다 | 그대로 두거나 메뉴에서 끈다 |
| 데스크탑이나 문서 폴더 | 그 폴더의 파일을 읽어 달라고 했을 때 | 원하는 대로 |

손쉬운 사용, 입력 모니터링, 음성 인식 권한은 필요 없다. 그런 창이 뜨면 허용하지 않는다. 권한은 시스템 설정 > 개인정보 보호 및 보안에서 바꾼다.

녹음은 이 맥 안에서만 받아 적고 바로 지운다. 받아 적은 글과 답은 Claude로 간다.

## 설정

`~/Library/Application Support/orca-voice/dev/jackson/config.json`을 고치고 앱을 다시 켠다. 목소리와 빠르기는 메뉴에서 바로 바꾸거나 말로 바꾼다("조금 더 빠르게 말해 줘"). 적지 않은 값은 `daemon/src/config.ts`의 기본값을 쓴다.

## 문제 해결

기록은 메뉴의 "기록 폴더 열기"에 있다(`dev/jackson/data/`). 대화는 `conversation.log`, 앱은 `app-log.jsonl`, 데몬의 오류는 `daemon-stderr.log`, 걸린 시간은 `metrics.jsonl`이다.

| 증상이나 들리는 말 | 뜻 | 할 일 |
|---|---|---|
| 눌러도 반응이 없다 | 다른 앱이 같은 단축키를 쓴다 | `config.json`의 `hotkey`를 바꾼다. `app-log.jsonl`에 `hotkey_failed`가 있다 |
| "마이크 권한이 필요합니다" | 권한이 꺼져 있다 | 메뉴 > 마이크 설정 열기 |
| "음성 처리 프로그램이 멈춰 다시 켜고 있습니다" | 데몬이 죽었거나 15초 넘게 답하지 않았다 | 기다린다. 다시 준비되면 말한다. 하던 말은 다시 한다 |
| "…메뉴 막대에서 데몬 다시 시작을 눌러 주세요" | 1분 안에 네 번 꺼져 그만두었다 | 함께 말한 이유를 고치고(대개 Claude 로그인) 메뉴 > 데몬 다시 시작 |
| "받아쓰기 모델이 멈춰 Apple 인식기로 듣고 있습니다" | Whisper가 되지 않는다. 승인은 받지 않는다 | `scripts/start-jackson.sh --check` |
| "목소리 모델이 멈춰 시스템 음성으로 말씀드립니다" | 모델이 세 번 죽었다. 대개 메모리가 모자란다 | 1분 뒤 다시 말하면 스스로 되살려 본다. 큰 앱을 닫는다 |
| 유나 목소리가 가끔 섞인다 | 문장 하나를 만들지 못했거나, 다른 프로그램이 목소리 모델을 쓰고 있다 | 그대로 둔다. 되풀이되면 `daemon-stderr.log` |
| "답을 가져오지 못했습니다" | Claude의 한도, 로그인, 인터넷 | 함께 말한 이유를 본다. 앞 대화는 남아 있다 |
| 승인한 일의 결과를 확인해 달라고 한다 | 승인한 일을 하던 중에 꺼졌다 | 직접 확인한다. 저절로 다시 하지 않는다 |
| 저절로 알아듣지 않고 계속 듣는다 | 주변 소리가 말소리만큼 크다 | 톡 눌러 마치거나 길게 눌러 말한다 |

앱 자체가 멈추면 알려 줄 것이 없어 조용하다. 메뉴도 열리지 않으면 활성 상태 보기에서 OrcaVoice를 끝내고 다시 켠다. 데몬과 모델은 앱이 끝나면 함께 끝난다.

## 되돌리기

```sh
scripts/start-jackson.sh --back    # 이 앱을 끝내고 옛 앱(dev/mvp-trial)을 켠다
```

옛 앱은 개발하던 맥에만 있다. 새로 설치한 맥에서는 `--back`이 "옛 앱의 사본이 없습니다"라며 아무것도 하지 않는다.

- "Orca와 함께 켜고 끄기"도 끈다. 시스템 설정 > 일반 > 로그인 항목에 OrcaVoice가 남아 있으면 거기서 끈다. 메뉴에서 먼저 끄면 남지 않는다.
- 옛 앱의 설정과 기록은 새 앱이 쓰지 않으므로 그대로다. 두 앱의 대화는 서로 이어지지 않는다.
- 완전히 지우려면 메뉴에서 "Orca와 함께 켜고 끄기"를 끄고 앱을 종료한 뒤 `dev/jackson` 폴더를 휴지통에 넣는다. 다른 폴더(`dev/voice-lab`, `dev/voices`, `dev/vendor`)는 함께 쓰는 것이라 남긴다. 새로 설치한 맥에서 모두 지우려면 `~/Library/Application Support/orca-voice`를 통째로 버린다.

## 사용 조건

받는 것과 저장소에 든 소리의 라이선스다. 2026-12-23에 출처의 표기를 확인했다.

| 무엇 | 라이선스 | 출처 |
|---|---|---|
| 받아쓰기 모델: Whisper large-v3-turbo와 그 ggml 변환본 | MIT | [원본 카드](https://huggingface.co/openai/whisper-large-v3-turbo), [변환본 카드](https://huggingface.co/ggerganov/whisper.cpp) |
| whisper.cpp | MIT | [LICENSE](https://github.com/ggml-org/whisper.cpp/blob/v1.9.6/LICENSE) |
| 목소리 모델: Qwen3-TTS 0.6B Base와 8비트 변환본 | Apache-2.0 | [원본 카드](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base), [변환본 카드](https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-0.6B-Base-8bit) |
| mlx-audio, MLX | MIT | [mlx-audio](https://github.com/Blaizzy/mlx-audio/blob/main/LICENSE), [MLX](https://github.com/ml-explore/mlx/blob/main/LICENSE) |
| Claude Agent SDK, Claude Code | Anthropic의 약관 | [패키지](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) |

`assets/`의 기준 음성과 저장한 말은 모두 Qwen3-TTS로 합성한 것이고 녹음한 사람은 없다. Orca-Voice과 네 목소리는 글로 설명해 만들었고([docs/voice-design.md](docs/voice-design.md)), Sohee는 Qwen3-TTS에 들어 있는 목소리로 합성했다. Sohee의 바탕이 된 사람이 있는지는 확인하지 못했다. 이 저장소의 코드에는 라이선스를 정하지 않았다.

## 개발

```sh
cd daemon
npx --no-install tsc --noEmit                      # 타입
node --test $(ls test/*.test.ts | grep -v stt-real)   # 가짜로 하는 전체 시험. 2~3분
node --test test/stt-real.test.ts                  # 진짜 Whisper와 설치된 앱의 Apple 인식기
cd .. && scripts/build-test-app.sh && scripts/build-test-app.sh selftest   # 앱의 자체 점검
```

앱까지 띄우는 시험은 `daemon/testkit/app-e2e.ts`(가짜 부품), 처음부터 끝까지는 `daemon/testkit/whole-real.ts`(진짜 부품, 음량 0)다. 요구사항은 [SoT.md](SoT.md), 설계는 [proposals/001-design.md](proposals/001-design.md), 단계마다의 기록은 `docs/progress/`에 있다.

- `test/stt-real.test.ts`와 앱의 Apple 인식기를 쓰는 시험은 `scripts/build-app.sh`로 만든 앱이 있어야 한다.
- 합성한 녹음(`spikes/`)은 저장소에 없다. 그것을 읽는 시험 하나(`approval.test.ts`의 "말 중간에서 자르면")는 새로 받은 폴더에서 건너뛴다.
- `scripts/speak.sh`, `voice.sh`, `ack-hook.sh`, `try-*.sh`, `voice-ab.sh`, `endpoint-eval.sh`는 개발하던 맥의 파일을 쓴다. 새로 받은 맥에서는 쓸 수 없고, Orca-Voice에도 필요하지 않다. `ack-hook.sh`가 소리를 낼 터미널의 번호는 `~/Library/Application Support/orca-voice/dev/speak/ack/terminal`에 적는다.
