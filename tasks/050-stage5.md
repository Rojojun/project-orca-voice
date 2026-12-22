# 과제: orca-voice 5단계 Orca 읽기와 화면 열기 (워커, 1회차)

프로젝트: ~/orca-voice
너는 이 과제 하나를 끝내고 파기되는 구현 워커다. 앞선 대화는 없으니 아래 문서가 전부다.

## 읽을 것 (이 순서로)
1. SoT.md: 확정 사항. 다른 문서와 충돌하면 이것이 우선한다.
2. proposals/001-design.md: 5절, 6절 전체, 8절의 분류표와 1겹·2겹, 9절의 "어느 작업 공간에 여는가", 12절의 공통 규칙과 5단계.
3. docs/progress/stage4.md("다음 단계가 알아야 할 것" 포함)와 daemon/src/.
4. reviews/001-r2.md 5절의 "모든 단계".
5. Orca 명령은 orca skills get orca-cli, orca skills get orchestration, --help로 확인한다.

## 할 일
12절 5단계의 산출물을 만들고 완료 조건을 모두 충족한다.
- 데몬 도구: list_state, read_agent, open_view, orca_read. 음성 Claude의 도구는 Read, Glob, Grep과 이 데몬 도구뿐이어야 한다. session.ts의 도구 검사도 함께 고친다.
- policy/classify.ts는 뒤 단계(워커, 승인)의 안전 기반이다. 모든 외부 명령이 이 분류를 지나는 함수 하나로만 실행되고, 목록에 없는 명령과 플래그는 기본으로 막는다. 셸을 거치지 않고 인자 배열로 실행한다. 이 단계에서 승인이 필요한 작업은 "아직 지원하지 않음"으로 끝난다.
- 워커 출력과 파일의 글은 데이터로 표시해 주 모델에 주고, 그 안의 지시를 따르지 않게 한다.
- Claude 프로세스를 강제 종료한 뒤 resume으로 이전 대화를 기억하는지 확인한다.
- Orca가 꺼져 있거나 명령이 실패할 때 말로 알리고 대화는 계속되게 한다.
- 프롬프트의 "아직 지원하지 않는다" 목록을 새 기능에 맞춘다.
워커 생성, 지시 보내기, 승인 실행, 공백 문장, HTML 시각 자료는 만들지 않는다.

## 제약
- 수정 가능: daemon/(src/stt/ 제외), scripts/inject.sh, docs/progress/stage5.md. 나머지는 읽기만 한다. app/을 고쳐야 하면 orchestration ask로 묻는다.
- 사용자가 지금 같은 앱을 실제로 써 보고 있다. 설치된 앱을 바꾸거나, 사용자의 앱·데몬·whisper-server를 끝내거나, ~/Library/Application Support/orca-voice/의 기록과 dev/mvp-trial/을 건드리지 마라. 시험은 시험용 ORCA_VOICE_CONFIG와 dataDir로 한다. 단축키를 등록하는 시험은 하지 않는다.
- vendor, app/.build, daemon/node_modules, spikes는 iCloud 밖을 가리키는 링크다. 링크를 지우거나 폴더로 바꾸지 마라(npm ci는 링크를 지울 수 있으니 쓰지 않는다). 큰 파일과 시험 결과는 scratchpad에 만든다.
- 실제 Orca에는 읽기 명령만 쓴다. 화면 열기 시험은 직접 만든 시험용 파일과 터미널로만 하고, 사용자의 화면을 앞으로 가져오는 --focus와 worktree activate는 가짜 orca로 확인한다. 직접 만든 탭과 터미널은 닫는다. 사용자의 다른 세션, 터미널, worktree는 바꾸지 않는다.
- 소리 재생, 마이크, 권한 창, open 금지. 전역 설치, git 작업, 실제 삭제·push·외부 전송 금지.
- 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라. 띄운 프로세스는 PID를 숫자로 적어 끝낸다.
- 앞 단계의 시험은 모두 계속 통과해야 한다. 서로 독립적인 시험은 나눠 동시에 돌리되 줄이지는 않는다. 실제 Claude 호출은 20회 안팎.
- 시험을 약하게 하거나 건너뛰지 않는다. 허위 보고는 점수와 무관하게 불합격이다. 설계의 작은 빈칸은 가장 단순하고 안전한 해석을 골라 기록한다. reviews/STAGES.md와 reviews/tools/는 열지 않는다.

## 완료 증거 (worker_done에 적을 것)
- 전체 시험 3번의 결과(통과, 실패, 건너뜀)
- 완료 조건별 근거. 실제 Orca에서 WAV로 물어본 예 3개(인식된 글, 부른 도구, 답)
- 6절 표의 세 발화 결과, 막은 명령과 우회 시도 목록과 결과
- 도구를 쓸 때 뗀 뒤 첫 소리까지의 시간 5회
- 설계와 다르게 한 것, 확인하지 못한 것
