# 과제: 3단계 2회차 채점

대상: snapshots/stage3-r2/ 와 설치된 ~/Library/Application Support/orca-voice/OrcaVoice.app (읽기와 실행 파일의 직접 실행만).
기준: reviews/STAGES.md 4절. 직전 평가는 reviews/030-r1.md다.

- 바뀐 곳은 scripts/build-app.sh, scripts/run.sh, docs/progress/stage3.md뿐이라고 보고됐다. 1회차 스냅샷과 비교해 확인하라. 바뀌지 않은 항목은 직전 점수를 유지해도 된다. scripts/setup.sh와 stt-eval.ts는 2단계 워커의 작업 중인 파일이니 무시하라.
- 워커가 확인하지 못했다고 한 교체 과정을 본다: 번들 안의 파일 셋을 mv로 바꾸므로 도중에 끊기면 섞인 번들이 남는다. 실제로 문제가 되는지, 링크나 잘못된 경로를 거부하는지 확인하라. 설치 스크립트를 시험할 때는 사본에서 설치 경로를 scratchpad로 바꿔 쓴다.
- STAGES.md의 권한 요청 문구를 "시작할 때나 누를 때"로 바꾸자는 네 제안을 받아들인다. STAGES.md를 고쳐라.
- open으로 띄우거나 마이크, 권한 창을 여는 시험은 하지 않는다.

산출물: reviews/030-r2.md. 짧아도 된다. worker_done에 단계 점수와 남은 것을 요약하라.
