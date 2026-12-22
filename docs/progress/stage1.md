# 1단계 진행 기록: 데몬 뼈대와 상태 기계

2026-12-22, 1회차 워커.

## 실행 방법

```sh
cd daemon
npm install        # 개발용 typescript, @types/node만 받는다. 실행 의존성은 없다.
node --test        # 전체 시험
npm run typecheck  # 타입 검사
```

`main.ts`는 4단계 산출물이라 아직 띄울 수 있는 프로그램은 없다.

## 만든 파일

| 파일 | 내용 |
|---|---|
| `src/protocol.ts` | 메시지 타입, 줄 읽기와 검사, `encode`, 앱 메시지를 상태 기계 이벤트로 바꾸는 `toMachineEvent` |
| `src/machine.ts` | `initialState(config)`, `step(state, event)` |
| `src/config.ts` | `loadConfig()`, 기본값, 키별 검사 |
| `src/stt/types.ts`, `src/speech/types.ts` | 엔진 교체 경계 |
| `src/speech/splitter.ts`, `speakable.ts` | 문장 분할, 듣기 좋게 바꾸기 |
| `src/speech/queue.ts` | 재생 대기열, 상태 기계의 효과를 대기열에 잇는 `applySpeechEffect` |
| `src/speech/player.ts` | TTS 엔진 등록 목록(`ttsEngines`), 두 종류의 재생 |
| `test/fakes/{orca,git,gh,curl}` | 인자를 `ORCA_VOICE_FAKE_LOG` 파일에 JSON 한 줄로 기록 |
| `testkit/` | 시험 도구. `test/` 안의 `.ts`, `.mjs`는 `node --test`가 모두 시험으로 실행하므로 밖에 두었다. |

## 평가 001-r2의 1단계 지시 반영

| 지시 | 반영 |
|---|---|
| 재생 실패 | 일반 문장은 다음으로, 질문과 유예 안내는 작업 취소 후 안내 |
| `label` | `action_proposed.label`. "~합니다", "~했어요", "~가 실패했어요"에 쓴다. |
| 설정값 전달 | `initialState(config)`. `Config`를 그대로 넘겨도 된다. |
| `enqueue`의 `turnId`, `focus` | 추가 |
| 120초를 넘긴 결과 | 미뤄 둔 실행 결과 대기열로 통일 |
| 시험 폴더를 지우지 않음 | 시스템 임시 폴더에 `orca-voice-config-*`, `orca-voice-fakes-*`가 남는다. |

## 설계의 빈칸을 정한 것

상태 기계

- **`hud.state` 값**: `idle`, `transcribing`, `thinking`, `speaking`, `asking`, `executing`. "준비 중"과 "듣는 중"은 앱이 스스로 표시하므로 보내지 않는다. 3단계 앱의 `Hud.swift`가 받는 이름과 맞췄다.
- **`action_done.message`**는 결과 문구 뒤에 덧붙일 말(실패라면 이유)이다. 결과 문구 자체는 `label`로 만든다.
- **누를 때 재생 중이던 공백 문장**은 보관하지 않고 버린다. 나중에 읽으면 때가 지난 말이다.
- **받아쓰기 실패와 마이크 오류** 때 보관한 문장이 있으면 안내를 먼저 말하고 끊긴 문장부터 이어 읽는다. 무음이면 안내 없이 이어 읽는다.
- **`heardUntil`**은 재생 시간을 글자당 130ms(`spikes/stt/wav`의 길이에서 구한 어림값)로 나눠 단어 단위로 줄인 값이다. 탭으로 중단한 뒤의 다음 메시지에도 한 번 붙는다. `[끼어듦: …]` 꾸밈은 4단계 brain의 일이다.
- **앱의 `stopped`가 `key`보다 먼저 올 때**: 데몬이 멈추지 않은 문장이 `stopped`로 끝나면 누름으로 보고, 다음 문장을 틀지 않은 채 `key`를 기다린다. 승인 질문과 유예 안내에서는 `answerMs` 안에 누름이 없으면 취소한다. 일반 문장에서는 다음 누름까지 조용히 기다린다.
- **실행 중에 눌러 대화로 넘어간 뒤 120초가 지나면** "아직 끝나지 않았어요"를 결과 대기열에 넣는다. 결과가 먼저 오면 결과만 말한다. `exec` 타이머는 하나뿐이라, 그사이 다른 작업을 실행하면 앞 작업의 "아직" 안내는 나오지 않는다. 결과는 나온다.
- **60초 안내**: `recorded.ms`가 `maxRecordMs` 이상이고 글자가 나왔을 때 "앞부분까지만 들었어요"를 말한다.
- `sound` 효과는 타입만 있고 1단계에서는 내지 않는다. 듣기 시작 소리는 앱이 낸다.

메시지

- `mic`의 `undetermined`는 권한 없음으로, 치명적이지 않은 `error: audio_failed`는 마이크 열기 실패로 상태 기계에 전한다. 앱은 권한이 있는데 열지 못하면 `mic: granted`와 `audio_failed`를 함께 보낸다.

음성

- 문장 분할은 마침표 다음 글자를 보고 끊는다. **글 블록이나 턴이 끝나면 `flush()`를 불러야** 마지막 문장이 나온다. 코드 블록과 표는 한 조각으로 나오며 `speakable()`이 "화면에 띄워 둘게요."로 바꾼다.
- 번호 목록의 "1."과 `e.g.`, `i.e.`, `vs.`에서도 끊지 않는다.
- 경로로 보는 것은 `/`, `~/`, `./`로 시작하거나 확장자로 끝나는 것뿐이다. "읽기/쓰기/실행", `feature/login`은 그대로 읽는다.
- 공백 채우기의 고정 문구("네, 보고 있어요.")도 `source: "filler"`로 넣어야 주 답변이 왔을 때 버려진다.

설정

- 표의 `bins.orca` 같은 이름은 중첩 객체로 읽는다. JSON이 깨졌으면 기본값을 쓰고 파일은 그대로 둔다.
- 경로는 절대 경로, `~/…`, `vendor/…`만 받는다. 시간은 0보다 크고 Node 타이머의 한계(약 24.8일) 이하여야 한다. 한계를 넘으면 타이머가 1ms로 바뀌어 유예가 사라지기 때문이다.
- `stt.terms`의 기본값은 `spikes/stt/run_whisper.sh`의 프롬프트를 용어로 나눈 것에 보강 용어를 더한 것이다.

## 다음 단계가 알아야 할 것

- 2단계: `peakRms`는 `recorded` 이벤트에만 있고 `transcribe` 효과와 `SttEngine`에는 없다. 음량으로 무음을 거르려면 조립하는 쪽이 WAV 경로별로 기억하거나 파일에서 다시 잰다.
- 4단계: 효과를 실행하는 중에 생긴 이벤트는 줄을 세워 차례로 `step`에 넣는다. 예는 `test/loop.test.ts`의 `feed`다.
- 7단계: 실행 결과를 Claude에게 알리는 효과는 없다. `action_done`을 만드는 쪽이 함께 알린다.

## 확인하지 못한 것

- 실제 앱, 실제 소리, 실제 STT와 Claude를 붙인 동작. 이 단계의 시험은 모두 가짜 앱과 가짜 엔진으로 한다.
- 글자당 130ms는 합성음 12문장의 어림값이다. 다른 목소리나 속도에서는 `heardUntil`과 공백 문장의 남은 시간이 달라진다.
