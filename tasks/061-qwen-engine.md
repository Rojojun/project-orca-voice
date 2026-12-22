# 과제: 앱의 목소리를 Qwen3-TTS Sohee로 연결 (워커)

너는 이 과제 하나를 끝내고 파기되는 구현 워커다. 앞선 대화는 없다.
작업 사본: "$HOME/Library/Application Support/orca-voice/dev/mvp-qwen/" (채점에서 100점을 받은 MVP의 사본). 코드는 여기서만 고친다.
원본 프로젝트 ~/orca-voice 에서는 다른 워커가 5단계를 만들고 있으니 읽기만 한다. 나중에 원본에 합치기 쉽게 바꾼 파일을 최소로 하고, 새 코드는 새 파일로 둔다.

## 읽을 것
원본의 SoT.md(R6, D1, D10, D11), proposals/001-design.md의 TTS와 말하기 대기열 부분, 사본의 daemon/src/speech/(특히 types.ts의 FileTtsEngine)와 docs/progress/stage4.md. 참고 구현: "$HOME/Library/Application Support/orca-voice/dev/speak/server.py"(이미 소리가 나는 것을 확인함), dev/voice-lab/의 문서와 측정값.

## 할 일
- FileTtsEngine을 구현하는 Qwen 엔진을 만든다. 데몬이 띄우는 상주 Python 프로세스(voice-lab의 venv와 models/qwen3-0.6b-8bit를 읽기 전용으로 사용), 표준 입출력으로만 통신, 포트를 열지 않는다. voice는 sohee, lang_code는 korean.
- 앱이 준비될 때 미리 적재하고 데운다. 문장을 새로 합성하는 중에 끼어들면 바로 중단되고, 옛 소리가 나오지 않아야 한다. 데몬이 끝나거나 강제 종료돼도 Python 프로세스가 남지 않아야 한다.
- 적재 실패, 시간 초과, 프로세스 죽음에는 그 문장부터 Yuna로 바꿔 말하고 대화가 계속되게 한다. 임시 WAV는 재생 뒤 지운다.
- 설정에서 엔진을 고를 수 있게 하고 이 사본의 기본값은 Qwen으로 한다. 사용자의 기존 config.json이 있어도 동작해야 한다.
- 영어 용어와 숫자, 파일 이름이 이상하게 읽히지 않는지 만든 WAV를 Whisper로 다시 인식시켜 확인한다. 말끝이 잘리거나 비정상으로 길어지는 출력을 막는 상한을 둔다.
- 목표: 짧은 첫 문장의 합성이 중앙값 0.6초 이하. 넘으면 첫 문장을 짧게 나누는 등의 방법을 찾고, 스트리밍이 꼭 필요하면 얼마나 줄어드는지 재서 보고한다. 메모리 최대값을 재고 줄일 방법을 적용한다(예: 캐시 상한).
- 원본의 scripts/try-mvp.sh와 같은 방식으로 이 사본을 띄우는 명령을 사본의 scripts/try-qwen-app.sh로 만든다. Swift 앱을 다시 빌드하지 않아도 되면 빌드하지 않는다. 필요하면 orchestration ask로 묻는다.

## 제약
- 사용자가 지금 mvp-trial의 앱과 dev/speak의 음성 서버를 쓰고 있다. 그 프로세스, 파일, ~/Library/Application Support/orca-voice/의 기록을 건드리지 마라. 앱을 실제로 띄우는 것은 내가 한다. 시험은 시험용 ORCA_VOICE_CONFIG와 dataDir로 한다. 단축키를 등록하는 시험은 하지 않는다.
- 이 폴더는 ~/Desktop 밖이라 권한 확인이 뜰 수 있다. 막히면 orchestration ask로 묻는다.
- 소리 재생, 마이크, 권한 창, open, 전역 설치, git, 외부 전송 금지. 모델을 새로 받지 않는다. 무거운 모델은 한 번에 하나만 적재한다(메모리 18GB).
- 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라. 띄운 프로세스는 PID를 숫자로 적어 끝낸다.
- 기존 시험은 모두 통과해야 하고 약하게 하거나 건너뛰지 않는다. 독립적인 시험은 동시에 돌린다. 소리를 들은 것처럼 쓰지 마라. 허위 보고는 불합격이다.

## 완료 증거 (worker_done에 적을 것)
바꾼 파일과 새 파일, 전체 시험 3번의 결과, 첫 문장 합성 시간(10회, 부하 포함), 뗀 뒤 첫 소리까지의 추정, 중단·죽음·적재 실패 시험, 되인식 결과, 메모리, 띄우는 명령, 확인하지 못한 것.
