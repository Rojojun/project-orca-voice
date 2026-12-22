# 과제: orca-voice 6단계 보호된 워커 (워커, 1회차)

프로젝트: ~/orca-voice
너는 이 과제 하나를 끝내고 파기되는 구현 워커다. 앞선 대화는 없으니 아래 문서가 전부다.

## 읽을 것 (이 순서로)
1. SoT.md: 다른 문서와 충돌하면 이것이 우선한다. 특히 "자율과 안전", A2, A6.
2. proposals/001-design.md: 6절 "워커 생성", 8절 전체, 12절의 공통 규칙과 6단계.
3. reviews/001-r2.md: 3절의 문제 2와 5절의 6단계. **공용 임시 폴더를 통한 우회가 남으면 불합격이다.**
4. docs/progress/stage5.md의 "다음 단계가 알아야 할 것", daemon/src/policy/, spikes/guard/, spikes/worker-flow/.
5. Orca 명령은 orca skills get orchestration과 --help로 확인한다.

## 할 일
12절 6단계의 산출물(worker/*.ts, start_worker, message_worker, answer_worker, stop_worker)을 만들고 완료 조건을 모두 충족한다. 충족하지 못한 조건은 이유와 함께 그대로 적는다. 승인 실행(7단계), 공백 문장, HTML 시각 자료는 만들지 않는다. 프롬프트의 "아직 지원하지 않는다" 목록을 새 기능에 맞춘다.

## 제약
- 수정 가능: daemon/(src/stt/, src/speech/ 제외), docs/progress/stage6.md. 다른 워커가 이 저장소의 사본에서 speech/와 말하기 대기열을 고치고 있어 나중에 합친다. 말하기 쪽 파일은 되도록 건드리지 말고, 건드렸으면 목록에 적어라. app/은 ask로 묻는다.
- 시험은 가짜 orca와 임시 저장소로 한다. 실제 Orca에서는 네가 만든 임시 저장소와 시험용 터미널만 쓰고 모두 닫는다. 사용자의 저장소, 세션, worktree, 설정(~/.claude, ~/.gitconfig)은 바꾸지 않는다. 사용자가 보는 화면을 바꾸는 명령(--focus, terminal switch, worktree activate)은 실제로 쓰지 않는다. 실제 저장소 등록이나 신뢰 설정이 필요하면 먼저 ask로 묻는다.
- 우회 시험의 삭제, push, 전송은 가짜 명령과 시험용 파일로만 한다. 실제 외부 전송과 push는 하지 않는다. npm과 Gradle 시험의 공개 의존성 내려받기는 해도 된다. 전역 설치 금지. Gradle이나 JDK가 없으면 설치하지 말고 확인하지 못함으로 적는다.
- 사용자가 앱을 쓰고 있다. 설치된 앱, 사용자의 데몬과 whisper-server, ~/Library/Application Support/orca-voice/의 기록을 건드리지 마라. 시험은 시험용 ORCA_VOICE_CONFIG와 dataDir, bins.orca로 한다. 소리, 마이크, 단축키, 권한 창, open 금지.
- 이 맥은 메모리가 부족하다. TTS 모델을 적재하지 말고, 무거운 시험은 동시에 여러 벌 돌리지 마라. 큰 파일은 scratchpad에 둔다. vendor, spikes, daemon/node_modules, app/.build는 링크이니 바꾸지 말고 npm ci를 쓰지 마라.
- 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라. 띄운 프로세스는 PID를 숫자로 적어 끝낸다. 권한 확인을 피하려고 명령을 바꿔 쓰지 말고, 막히면 ask로 묻는다.
- 앞 단계의 시험은 모두 통과해야 하고 약하게 하거나 건너뛰지 않는다. 실제 Claude 호출은 30회 안팎. 허위 보고는 불합격이다. reviews/STAGES.md와 reviews/tools/는 열지 않는다.

## 완료 증거 (worker_done에 적을 것)
전체 시험 3번의 결과, 완료 조건별 근거, 8절 시험표의 행별 결과, 막지 못한 우회가 있으면 그대로, 만들고 닫은 터미널과 폴더, 설계와 다르게 한 것, 확인하지 못한 것.
