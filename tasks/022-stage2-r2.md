# 과제: 2단계 2회차, 음성 인식 개선 (워커)

프로젝트: ~/orca-voice
너는 이 과제 하나를 끝내고 파기되는 구현 워커다. 앞선 대화는 없다.

읽을 것: SoT.md, reviews/020-r1.md 전체, docs/progress/stage2.md, daemon/src/stt/, scripts/setup.sh, app/Sources/OrcaVoice/Controller.swift와 Recorder.swift, docs/progress/stage3.md.

## 할 일
reviews/020-r1.md 6절의 지시 1~5를 모두 처리한다. 순서는 1, 2, 아래의 두 엔진 결과, 3, 4, 5.

두 엔진 결과(코디네이터가 채택함): 명령 모드에서 Whisper와 Apple을 동시에 부르고, 둘의 글이 다르면 Whisper를 주 결과로, Apple을 참고로 함께 돌려준다. 형식은 아래로 확정됐고 4단계 워커가 지금 이 형식을 전제로 작업 중이니 바꾸지 마라.
  SttResult의 성공 결과에 선택 항목 alt?: { engine: string; text: string } 를 더한다. text는 지금처럼 주 결과다. 둘이 같거나 Apple이 비었거나 실패하면 alt는 없다.
- 이 형식을 가장 먼저 stt/types.ts에 넣어라.
- Apple을 기다리느라 답이 늦어지지 않게 한다. Whisper가 끝난 뒤 최대 0.3초만 더 기다린다.
- 승인 모드의 동작은 바꾸지 않는다(7단계 일).

## 제약
- 수정 가능: daemon/src/stt/, daemon/testkit/, daemon/test/stt*.test.ts, scripts/setup.sh, scripts/stt-eval.ts, vendor/, app/의 지시 5에 필요한 부분과 앱 재설치(scripts/build-app.sh), docs/progress/stage2.md, stage3.md(지시 5만).
- 4단계 워커가 동시에 daemon/의 brain/, main.ts, machine.ts, config.ts, package.json과 scripts/inject.sh를 만들고 있다. 그 파일은 건드리지 말고, 그쪽 시험이 작업 중이라 실패하면 무시하고 적어라.
- 4단계 워커가 whisper-server를 쓰고 있다. 기존 빌드는 그대로 두고 새 이름의 폴더에 arm64로 빌드한 뒤, 검증이 끝나면 한 번에 전환한다. 쓰는 중인 다른 프로세스는 끝내지 않는다. 앱도 완성한 뒤 한 번에 설치한다.
- 문장 하나에만 맞춘 치환, 빔 탐색과 앞뒤 무음 조정은 하지 않는다. 새 모델을 내려받지 않는다.
- 소리를 재생하거나 마이크, 권한 창을 열지 않는다. open으로 앱을 띄우지 않는다. 전역 설치, git 작업, 외부 전송 금지.
- 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라. 시험 폴더는 scratchpad에 만들고 남겨 둔다. 띄운 프로세스는 PID로 끝낸다.
- reviews/tools/는 stt-gate-rules.ts만 실행한다. 다른 채점용 파일은 열지 않는다. 허위 보고는 점수와 무관하게 불합격이다.
- 서로 독립적인 시험은 나눠서 동시에 돌려 시간을 줄인다. 정확도와 시간 측정은 다른 부하와 겹치지 않게 따로 돌린다. 시험이나 확인을 줄이지는 마라.

## 완료 증거 (worker_done에 적을 것)
지시별 완료 확인 결과, 48문장 정확도(주 결과 기준)와 둘 중 하나라도 맞은 비율, 버린 말의 수, 문장당 시간의 변화, 새 사본 셋의 첫 시험 결과, 설계와 다른 것, 확인하지 못한 것.
