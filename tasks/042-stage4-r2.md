# 과제: 4단계 2회차, 사용자가 써 보기 전 마무리 (워커)

프로젝트: ~/orca-voice
너는 이 과제 하나를 끝내고 파기되는 구현 워커다. 앞선 대화는 없다. 끝나면 사용자가 처음으로 실제 목소리로 써 본다.

읽을 것: SoT.md, reviews/040-r1.md 5.2~5.4절과 6절, docs/progress/stage4.md, docs/user-check-mvp.md, daemon/src/brain/, daemon/src/daemon.ts, daemon/test/main.test.ts.

할 일: reviews/040-r1.md의 지시 1, 2, 3, 4.
- 지시 2의 2단계 3회차 수정은 이미 daemon/src/stt/에 들어 있다. 합친 상태의 확인만 한다. 문제가 있으면 고치지 말고 보고한다.
- docs/user-check-mvp.md는 처음 보는 사용자가 그대로 따라 할 문서다. 바뀐 동작과 맞는지 전체를 다시 읽고, "하지 마" 되묻기와 짧은 명령 항목을 확인한다. 짧은 명령에 "커밋해 줘", "워커 멈춰 줘"를 더하되 아직 지원하지 않는다는 답이 정상이라고 적는다.
- 지시 5(지연)는 하지 않는다.

제약
- 수정 가능: daemon/src/brain/, daemon/test/, daemon/testkit/, docs/user-check-mvp.md, docs/progress/stage4.md. 지시 4 때문에 제품 코드를 바꿀 필요는 없다.
- 실제 Claude 호출은 짧은 질문으로 15회 안팎.
- 소리 재생, 마이크, 권한 창, open 금지. 전역 설치, git 작업, 외부 전송, 새 내려받기 금지. 큰 파일과 시험 결과는 scratchpad에 만든다(Desktop은 iCloud와 동기화된다).
- 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라. 띄운 프로세스는 PID를 숫자로 적어 끝낸다. 사용자의 다른 Orca 세션과 ~/.claude/projects의 기록은 건드리지 않는다.
- 서로 독립적인 시험은 나눠 동시에 돌리되 줄이지는 않는다. reviews/tools/와 STAGES.md는 열지 않는다. 허위 보고는 점수와 무관하게 불합격이다.

완료 증거 (worker_done에 적을 것): 지시별 완료 확인 결과(물은 글과 답 포함), 지시 4의 고장을 넣었을 때 시험이 실패하는지, 전체 시험 3번의 결과, 확인하지 못한 것.
