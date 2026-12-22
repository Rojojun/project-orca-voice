# 과제: 3단계 1회차 채점

대상: snapshots/stage3-r1/ (app/, scripts/, docs/의 고정 사본). 읽기와 실행만 하고, 망가뜨리거나 고쳐 보는 시험은 다른 사본에서 한다.
기준: reviews/STAGES.md 4절, RUBRIC.md 2절.

워커가 스스로 알린 일을 확인하고 판단하라.
- open으로 띄운 시험에서 앱이 Desktop의 WAV를 읽어 데스크탑 폴더 권한 창이 한 번 떴다. 과제는 권한 창을 띄우는 시험을 금지했다. F6에 해당하는지 판단하라.
- codesign --verify --strict가 빌드 몇 초 뒤 Desktop 동기화의 FinderInfo 때문에 실패할 수 있다. 앱을 ~/Library/Application Support/orca-voice/ 같은 동기화되지 않는 곳에 설치하면 서명과 데스크탑 권한 문제가 함께 풀리는지 검토하고, 맞다면 개선 지시에 넣어라.
- mic의 status로 failed를 보낸다. 설계의 메시지 표와 1단계 코드에 맞는지 본다.

사용자가 이 맥을 쓰고 있다. open으로 앱을 띄우지 말고, 마이크나 권한 창을 여는 시험을 하지 마라. 앱이 Desktop 아래의 파일을 읽게 해야 하면 실행 파일을 직접 실행하거나 WAV를 scratchpad에 둔다. 소리는 음량 0이나 파일로만 확인한다.

산출물: reviews/030-r1.md (RUBRIC 7절 형식). 개선 지시는 "4단계 시작 전에 고칠 것", "병행해도 되는 것", "사용자 확인이 필요한 것"으로 나눠라.
worker_done에 단계 점수, 불합격 조건 해당 여부, 4단계 전에 고칠 것을 요약하라.
