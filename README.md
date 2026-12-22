# 잭슨 (orca-voice)

Orca 옆에서 도는 음성 비서다. 단축키를 톡 누르고 말하면 이 맥에서 받아 적고, Claude가 답을 정하고, 잭슨의 목소리로 말한다. Orca의 상태를 알려 주고, 워커를 띄우고, 그림을 그려 준다. 삭제, push, 바깥 접속은 말로 승인해야만 한다.

처음 써 보는 것이라면 [docs/user-check.md](docs/user-check.md)를 먼저 본다. 10분이면 된다.

## 필요한 것

| 무엇 | 확인하는 법 | 없으면 |
|---|---|---|
| Apple 칩 맥, macOS 26 이상 | | 쓸 수 없다 |
| Node 26 이상 | `/opt/homebrew/bin/node --version` | 데몬이 켜지지 않는다. 다른 자리에 있으면 `config.json`의 `bins.node`에 적는다 |
| Claude Code에 로그인 | `~/.local/bin/claude`를 한 번 실행해 본다 | 데몬이 켜지지 않는다. 다른 자리에 있으면 `bins.claude`에 적는다 |
| Swift(Xcode 명령줄 도구), cmake | `swift --version`, `cmake --version` | 처음 빌드할 때만 쓴다 |
| Orca | `/Applications/Orca.app` | 대화는 되고 Orca의 일만 못 한다 |
| 목소리 모델(Qwen3-TTS) | `scripts/start-jackson.sh --check` | 시스템 음성(유나)으로 말한다. 맞장구와 진행음은 나오지 않는다 |

목소리 모델은 자동으로 설치하지 않는다. 이 맥에는 이미 `~/Library/Application Support/orca-voice/dev/voice-lab/`(파이썬 3.12, `mlx-audio` 0.6.13, 모델)과 `dev/voices/`(목소리 목록과 기준 음성)에 있다. 다른 맥에서는 두 폴더를 옮기거나, 모델을 [docs/voice-design.md](docs/voice-design.md)의 표에 있는 곳에서 받아야 한다. 다른 맥에서 해 보지는 않았다.

## 설치

이 맥에는 이미 만들어져 있다. 처음부터 하거나 코드를 고친 뒤에는 이 폴더에서 차례로 실행한다.

```sh
(cd daemon && npm ci --omit=optional)   # 데몬의 의존성. daemon/node_modules가 있으면 건너뛴다
scripts/setup.sh                        # 받아쓰기 모델(약 0.6GB)을 받고 whisper를 빌드한다
scripts/make-jackson.sh                 # 고정 사본을 만들고 빌드한다. 켜지는 않는다. 1~2분
```

`make-jackson.sh`는 앱과 데몬을 `~/Library/Application Support/orca-voice/dev/jackson/`에 복사한다. 그래서 이 폴더의 코드를 고쳐도 쓰는 앱은 바뀌지 않는다. 다시 실행하면 앞 사본의 소스는 `old/`로 옮기고, 설정과 기록은 그대로 둔다.

## 켜기와 끄기

```sh
scripts/start-jackson.sh           # 켜기
scripts/start-jackson.sh --check   # 켜지 않고 준비물만 검사
```

옛 앱이 켜져 있으면 끝내도 되는지 묻는다. `y`라고 답할 때만 끝낸다. 메뉴 막대의 아이콘에서 "준비 중"이 사라지면 쓸 수 있다.

- **톡 눌러 말하기**: `⌃⇧Space`(control + shift + space)를 톡 누르고 말한다. 말을 마치면 1.8초쯤 뒤에 저절로 알아듣는다. 다시 톡 누르면 바로 마친다.
- **길게 눌러 말하기**: 누른 채 말하고 뗀다. 주변이 시끄러울 때 좋다. **승인할 때는 이것만 쓴다.**
- **멈추기**: 잭슨이 말하거나 생각하는 중에 톡 누른다.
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

- "Orca와 함께 켜고 끄기"도 끈다. 시스템 설정 > 일반 > 로그인 항목에 OrcaVoice가 남아 있으면 거기서 끈다. 메뉴에서 먼저 끄면 남지 않는다.
- 옛 앱의 설정과 기록은 새 앱이 쓰지 않으므로 그대로다. 두 앱의 대화는 서로 이어지지 않는다.
- 완전히 지우려면 메뉴에서 "Orca와 함께 켜고 끄기"를 끄고 앱을 종료한 뒤 `dev/jackson` 폴더를 휴지통에 넣는다. 다른 폴더(`dev/voice-lab`, `dev/voices`, `dev/vendor`)는 함께 쓰는 것이라 남긴다.

## 개발

```sh
cd daemon
npx --no-install tsc --noEmit                      # 타입
node --test $(ls test/*.test.ts | grep -v stt-real)   # 가짜로 하는 전체 시험. 2~3분
node --test test/stt-real.test.ts                  # 진짜 Whisper와 설치된 앱의 Apple 인식기
cd .. && scripts/build-test-app.sh && scripts/build-test-app.sh selftest   # 앱의 자체 점검
```

앱까지 띄우는 시험은 `daemon/testkit/app-e2e.ts`(가짜 부품), 처음부터 끝까지는 `daemon/testkit/whole-real.ts`(진짜 부품, 음량 0)다. 요구사항은 [SoT.md](SoT.md), 설계는 [proposals/001-design.md](proposals/001-design.md), 단계마다의 기록은 `docs/progress/`에 있다.
