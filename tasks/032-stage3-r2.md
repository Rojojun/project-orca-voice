# 과제: 3단계 2회차, 앱 설치 위치 변경 (워커)

프로젝트: ~/orca-voice
너는 이 과제 하나를 끝내고 파기되는 구현 워커다. 앞선 대화는 없다.

읽을 것: SoT.md, reviews/030-r1.md의 5절과 6.2절, docs/progress/stage3.md, scripts/build-app.sh, scripts/run.sh.

할 일: reviews/030-r1.md 6.2절의 지시 1과 지시 2. 지시 3은 하지 마라(4단계가 맡는다).
지시 2의 README.md는 아직 없으므로 docs/progress/stage3.md에만 적는다. 데스크탑 폴더 권한은 시험 중 사용자 화면에 뜬 창에서 "허용"으로 기록됐다는 사실도 적는다.

제약
- 수정 가능: scripts/build-app.sh, scripts/run.sh, docs/progress/stage3.md, 설치 위치 때문에 꼭 필요한 app/의 경로. 프로젝트 밖에서는 ~/Library/Application Support/orca-voice/OrcaVoice.app만 만들거나 바꾼다. 그 폴더의 다른 파일은 건드리지 마라.
- 기존 설치본을 바꿀 때는 새 앱을 완성하고 검사한 뒤 교체한다. 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 직접 실행하지 마라. 스크립트에 교체가 필요하면 경로가 정확히 OrcaVoice.app인지 확인한 뒤에만 바꾸게 한다.
- open으로 앱을 띄우거나 마이크, 권한 창을 여는 시험 금지. 소리는 음량 0. tccutil, 시스템 설정 변경, 전역 설치, git 작업, 외부 전송 금지.
- 다른 워커가 daemon/에서 작업 중이다. daemon/은 건드리지 않는다. 사용자의 다른 Orca 세션도 건드리지 않는다.
- 허위 보고는 점수와 무관하게 불합격이다.

완료 증거 (worker_done에 적을 것)
- 빌드 1분 뒤, 속성을 지우지 않은 상태의 codesign --verify --deep --strict 결과
- 설치한 앱의 실행 파일로 돌린 --selftest 결과
- 빌드를 두 번 연속 했을 때의 결과(교체 경로 확인)
- 바꾼 파일, 확인하지 못한 것
