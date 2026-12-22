# 3단계. Swift 앱

2026-12-22 · 기준 `proposals/001-design.md` 2·3·4·11·12절, `reviews/001-r2.md` 5절

## 만든 파일

| 파일 | 내용 |
|---|---|
| `app/Sources/OrcaVoice/main.swift` | 시작, 메뉴, 종료 신호 |
| `Controller.swift` | 단축키, 녹음, 재생, 표시를 데몬 메시지와 연결 |
| `Hotkey.swift`, `Recorder.swift`, `Player.swift`, `AppleStt.swift`, `Hud.swift` | 설계 2절의 구성 요소 |
| `Bridge.swift` | NDJSON, 데몬 프로세스, 다시 띄우기 규칙 |
| `Selftest.swift`, `Support.swift` | 점검, 기록·옵션·설정 |
| `scripts/build-app.sh`, `scripts/run.sh` | 빌드·서명, 실행 |

## 실행

```sh
scripts/build-app.sh            # 빌드, 서명, 검사, 설치
scripts/build-app.sh --verify   # 설치한 앱의 서명만 검사
scripts/run.sh                  # 데몬과 함께 실행 (daemon/src/main.ts가 생기는 4단계부터)
scripts/run.sh --measure        # 데몬 없이 단축키와 마이크만 측정

A="$HOME/Library/Application Support/orca-voice/OrcaVoice.app/Contents/MacOS/OrcaVoice"
$A --selftest --out <폴더>      # JSON 하나를 출력. 모두 통과하면 종료 코드 0
$A --stdio-test --data-dir <폴더> --fake-mic spikes/stt/wav/01.wav --simulate-keys 500-2500
```

- 앱은 `~/Library/Application Support/orca-voice/OrcaVoice.app`에 설치하고 `run.sh`는 그 앱을 연다(SoT A7). `Info.plist`의 `OrcaVoiceProjectDir`은 프로젝트 폴더를 가리킨다.
- **예전 `app/build/OrcaVoice.app`은 더는 쓰지 않는다.** 지우지 않고 남겨 뒀으며, 새로 빌드해도 갱신되지 않는다.
- 시험 방식(`--selftest`, `--stdio-test`, `--daemon-test`)은 음량 0이고, 마이크를 열거나 마이크 권한 창, 설정 화면을 띄우지 않으며, 다른 앱을 앞으로 가져오지 않는다. `--audible`을 주면 소리가 난다.
- `--stdio-test`: 표준 입력에 데몬 메시지를, 표준 출력에 앱 메시지를 쓴다. 기록은 표준 오류와 `<data-dir>/app-log.jsonl`에 남는다. 표준 입력이 닫히면 진행 중인 재생과 인식을 마치고 끝난다.
- `--simulate-keys 누름-뗌,…`은 `ready`를 받은 뒤의 밀리초다. 실제 단축키와 같은 처리 함수를 부른다.
- `--simulate-mic-status denied`로 거부 경로를, `granted`만 주고 `--fake-mic`을 빼면 마이크 열기 실패를 재현한다.
- **시험은 설치한 앱의 실행 파일을 직접 실행한다. `open`으로 띄우면 앱이 Desktop 아래 파일을 읽을 때 폴더 권한 창이 뜬다.**

## 데스크탑 폴더 권한

프로젝트와 저장소가 데스크탑에 있으면 이 권한이 필요하다. 거부하면 데몬이 시작되지 않을 수 있다. 앱은 Desktop 밖에 설치하지만 데몬 코드, 모델(`vendor/`), 음성 Claude가 읽을 저장소가 Desktop 아래에 있기 때문이다. 거부한 경우의 안내 문구는 10단계에서 다룬다. 끄려면 시스템 설정 > 개인정보 보호 및 보안 > 파일 및 폴더에서 바꾼다.

## 측정값

`~/Library/Application Support/orca-voice/app-log.jsonl`(`dataDir`)에 남는다.

| 기록 | 값 |
|---|---|
| `key_down`, `key_up` | 누르고 뗀 시각(키 이벤트가 생긴 시각) |
| `mic_first_buffer` | 첫 버퍼가 도착한 시각, 그 버퍼가 녹음되기 시작한 시각 |
| `utterance` | 위 값과 차이(`keyToFirstBufferMs`, `keyToCaptureStartMs`), 누른 시간, `peakRms`, `speechOnsetMs`, `releaseToRecordedMs` |
| `measure_result` | 측정 방식에서만. 인식된 글과 마지막 녹음의 위치(`measure/last.wav`) |

`speechOnsetMs`가 0에 가까우면 마이크가 열리기 전에 말을 시작했을 수 있다. `last.wav`를 들어 확인한다.

## 빈칸을 채운 방식

- **마이크를 열지 못함.** 권한이 있는데 실패하면 `{t:"mic",status:"failed"}`와 `audio_failed`를 보낸다. 데몬의 `protocol.ts`는 둘 다 마이크 오류로 받는다. 마이크를 쓰지 못한 누름에는 `recorded`를 보내지 않는다.
- **권한이 바뀜.** 2초마다 상태를 보고 달라지면 `mic`을 보낸다. 거부된 채 누르면 앱이 설정 화면을 열고, 안내 음성은 데몬이 말한다.
- **60초 초과.** 뗌을 기다리지 않고 그때 `recorded`를 보낸다. 나중에 떼면 `key`만 보낸다.
- **메시지 순서.** 누르면 `key`를 먼저 보내고 재생을 멈춘다. 앞 녹음을 마무리하는 동안(최대 0.25초) 다시 누르면 앞의 `recorded`를 보낸 뒤에 새 `key`를 보낸다.
- **끝소리.** 키를 뗀 뒤 0.25초 더 녹음한다(`Controller.releaseTailMs`). 말끝에서 키를 바로 떼면 "하지 마"가 "하지"로 잘리기 때문이다. 마이크 버퍼가 늦게 오므로 그 시각까지의 소리가 들어올 때까지 최대 0.25초 더 기다린다.
  - `recorded.ms`는 설계대로 **누르고 있던 시간**이다. 데몬이 이 값으로 탭을 가리므로 늘리지 않았고, WAV만 0.25초 길다. 기록의 `releaseToRecordedMs`에는 늘어난 시간이 들어간다.
  - 그동안 다시 누르면 바로 끝내고, 앞의 `recorded`를 새 `key`보다 먼저 보낸다. 더 녹음하는 동안에도 최대 녹음 시간을 넘지 않는다.
  - 더 녹음하는 동안은 "듣는 중"으로 표시하고, 데몬이 보낸 소리는 내지 않는다. 탭도 똑같이 0.25초 늦게 끝난다.
- **재생.** 재생 중에 새 `play`가 오면 앞의 것은 `stopped`로 끝난다. 듣는 동안 온 `play`는 소리 없이 `stopped`로 답한다. 출력 장치가 바뀌면 그 문장을 처음부터 다시 읽는다.
- **준비 전의 누름.** `key`도 보내지 않는다.
- **다시 띄우기.** 처음 죽은 뒤 1, 2, 4초 간격으로 세 번 다시 띄우고, 60초 안에 모두 실패하면 멈추고 알린다. 메뉴로 다시 시작할 수 있다.
- **데몬 실행.** `<프로젝트>/daemon/src/main.ts`를 `bins.node`로 실행한다. 작업 폴더는 프로젝트 폴더다. 프로젝트 위치는 빌드할 때 `Info.plist`에 적으므로 폴더를 옮기면 다시 빌드한다.
- **표시와 신호음 이름.** 상태 기계의 이름과 데몬의 `HudState`를 받는다. 모르는 상태는 글자 그대로 보여 주고, 모르는 신호음은 기본음을 낸다.
- **녹음 파일.** 데몬이 지우고, 남은 것은 앱이 끝날 때 지운다.

## 뗀 뒤 더 녹음하는 시간의 확인 (2단계 2회차 워커)

가짜 마이크와 `--simulate-keys`로 잰 값이다. 최대 녹음 시간은 시험을 위해 3초로 줄였다.

| 누름-뗌(ms) | 고치기 전 WAV | 고친 뒤 WAV | 뗀 뒤 `recorded`까지(고친 뒤) |
|---|---|---|---|
| 500-1500 | 1,000ms | 1,260ms | 261ms |
| 500-1500, 1600-2600 | 1,000ms, 1,000ms | 1,100ms(다시 눌러 바로 끝남), 1,260ms | 102ms, 263ms |
| 500-3400 | 2,900ms | 3,000ms(한도에서 끝남) | 105ms |

두 경우 모두 `recorded.ms`는 누른 시간과 같았다. 실제 마이크로는 확인하지 못했다.

## 설계와 다른 것

- 설계의 파일 목록에 `Controller`, `Selftest`, `Support`를 더했다. 측정 방식(`--measure`)과 `--daemon-test`도 설계에 없던 것이다.
- 설치 위치는 `app/build`가 아니라 `~/Library/Application Support/orca-voice`다. Desktop의 동기화가 `.app`에 FinderInfo를 붙여, 빌드하고 몇 초 지나면 `codesign --verify --strict`가 실패했다.
- 서명과 검사는 임시 폴더(`$(getconf DARWIN_USER_TEMP_DIR)orca-voice-build`)에서 마친 뒤 설치한다. 검사에 실패하면 설치본은 바뀌지 않는다. 설치 경로가 `orca-voice/OrcaVoice.app`이 아니거나 그 안의 폴더가 심볼릭 링크이면 설치하지 않는다.
- 설치는 파일 세 개를 번들 안에 `.new`로 모두 복사한 뒤 이름을 바꾼다. 번들 전체를 한 번에 바꾸는 것은 아니어서, 이름을 바꾸는 도중에 끊기면 빌드를 다시 실행한다.
- `scripts/build-app.sh --verify`는 속성을 지우지 않고 설치한 앱을 그대로 검사한다.
- Apple 인식기의 설치 여부는 `AssetInventory.status`가 아니라 `installedLocales`로 본다. 앞의 것은 모델이 있어도 이 앱에는 `supported`를 돌려줬다.

## 시험 중에 생긴 일

`open`으로 띄우는 시험을 한 번 했을 때 앱이 Desktop의 WAV를 읽으면서 **데스크탑 폴더 권한 창이 떴고**(2026-12-22 19:54:50), 약 3초 뒤 **"허용"으로 응답이 기록됐다**(응답 내용은 `reviews/030-r1.md` 5절의 시스템 기록 확인). 따라서 앱은 지금 데스크탑 폴더를 읽을 권한을 갖고 있다. 권한 창을 띄우지 말라는 제약을 어긴 것이다. 그 뒤로 `open` 시험은 하지 않았다. `dev.orcavoice.app`의 폴더 권한 항목이 시스템에 남아 있고, 초기화하지 않았다. 마이크 권한 창은 뜨지 않았다.

## 확인하지 못한 것

- 실제 마이크 녹음(`EngineMic`), 녹음 중 입력 장치 변경, 재생 중 출력 장치 변경
- 실제 키 입력. 점검은 직접 만든 Carbon 이벤트로 했다.
- `scripts/run.sh`로 실제 실행, 마이크 권한 창, 다시 빌드한 뒤의 권한 유지
- 설치 위치에서 `open`으로 띄운 동작, 위치를 옮긴 뒤 데스크탑 폴더 권한이 유지되는지
- 화면에 뜬 HUD와 메뉴. HUD는 그림 파일로만 확인했다.
- 신호음이 녹음에 섞여 인식에 영향을 주는지. `activate`로 Orca가 앞으로 나오는지
- 실제 데몬과의 연결(4단계)

## 사용자가 확인할 것

1. `scripts/run.sh --measure`를 실행한다. 마이크 권한 창이 뜨면 허용한다. (U1)
2. `⌃⇧Space`를 누르자마자 "승인합니다, 워커 상태 알려 줘"라고 말하고 뗀다. "듣는 중" 표시와 신호음이 나고, 떼면 인식된 글과 마이크가 열린 시간이 보여야 한다. (U2, U3)
3. Orca가 앞에 있을 때도 되는지, Orca에 글자가 입력되지 않는지 본다. (U3)
4. 메뉴의 "기록 폴더 열기"에서 `measure/last.wav`를 들어 첫 음절이 잘렸는지 확인한다.
5. 메뉴에서 종료하고 `scripts/build-app.sh`를 다시 실행한 뒤 1번을 반복해, 권한을 다시 묻는지 본다.
6. 4단계 뒤 `scripts/run.sh`로 처음 실행하면 데스크탑 폴더 권한을 물을 수 있다. 데몬이 Desktop 아래에 있어 허용해야 한다.
