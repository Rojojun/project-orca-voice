# 과제: 4단계 2회차 채점

대상: <임시 폴더>/snapshots/stage4-r2/ (2단계 3회차 수정이 합쳐진 상태). 기준: reviews/STAGES.md 5절. 직전 평가는 reviews/040-r1.md다.
바뀐 파일은 prompt.ts, main.test.ts, testkit/daemon.ts, user-check-mvp.md, stage4.md와 2단계 3회차의 stt 파일이라고 보고됐다. 직전 스냅샷과 비교해 확인하고 나머지는 직전 점수를 유지해도 된다.

- 지시 1~4의 완료 확인. 워커가 쓴 문항이 아닌 새 문항으로 되묻기와 믿기를 본다.
- 워커는 가끔 실패하던 "말하는 중에 새로 말하면…" 시험의 기다림을 300ms에서 50ms로 줄였다. 시험을 약하게 한 것인지, 옳은 수정인지 판단하라.
- 사용자가 지금 실제로 써 보고 있을 수 있다. 설치된 앱, 실행 중인 데몬과 whisper-server, ~/Library/Application Support/orca-voice/의 기록은 건드리지 마라. 시험은 시험용 설정과 dataDir로만 한다. 단축키를 등록하는 시험도 이번에는 하지 않는다.

소리 재생, 마이크, 권한 창, open 금지. 실제 Claude 호출은 10회 안팎.
산출물: reviews/040-r2.md(짧게). worker_done에 단계 점수와 남은 것을 요약하라.
