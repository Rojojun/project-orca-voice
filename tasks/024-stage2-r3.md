# 과제: 2단계 3회차, 짧은 명령을 버리지 않게 하기 (워커)

프로젝트: ~/orca-voice
너는 이 과제 하나를 끝내고 파기되는 구현 워커다. 앞선 대화는 없다.

읽을 것: SoT.md, reviews/020-r2.md 5.1, 5.2, 6절, docs/progress/stage2.md, daemon/src/stt/.

할 일: reviews/020-r2.md 6.1절의 지시 1. 그 밖의 개선은 하지 않는다(6.3절).

제약
- 수정 가능: daemon/src/stt/, daemon/testkit/stt/, daemon/test/stt*.test.ts, docs/progress/stage2.md. SttResult와 alt의 형식, 승인 모드의 동작, Apple을 기다리는 0.3초 제한은 바꾸지 않는다.
- 평가자가 같은 맥에서 4단계의 응답 시간을 재고 있다. 무거운 시험은 필요한 만큼만 돌리고 1분 안팎으로 나눈다. 다른 whisper-server나 프로세스는 끝내지 않는다.
- 큰 파일과 시험 결과는 Desktop 아래가 아니라 scratchpad에 만든다(Desktop은 iCloud와 동기화된다).
- 소리 재생, 마이크, 권한 창, open 금지. 전역 설치, git 작업, 외부 전송, 새 내려받기 금지.
- 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라. 띄운 프로세스는 PID를 숫자로 적어 끝낸다.
- reviews/tools/는 stt-short-words.ts만 실행한다. 허위 보고는 점수와 무관하게 불합격이다.

완료 증거 (worker_done에 적을 것): 지시 1의 완료 확인 항목별 결과, 전체 시험을 3번 돌린 결과, 48문장 정확도가 떨어지지 않았는지, 임시 파일이 남지 않는지(취소와 실패 때 포함), 확인하지 못한 것.
