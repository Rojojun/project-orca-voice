# 과제: GitHub에 올릴 준비와 시험 두 가지 고치기 (워커)
프로젝트: ~/orca-voice. 앞선 대화는 없다. 읽을 것: SoT.md, README.md, scripts/, docs/progress/stage10.md, docs/progress/stage6.md의 마지막 절.
사용자의 요구: 비공개 저장소 project-orca-voice로 올리되, 받은 사람이 설치할 수 있게. **git init, 커밋, 저장소 생성, 푸시는 오케스트레이터가 한다. 너는 하지 마라.**
## 1. 시험
- test/jackson.test.ts: 가짜 OrcaVoice.app이 /bin/sleep을 복사한 것이라 서명이 맞지 않아 macOS가 "손상됨" 창을 수십 개 띄웠다. 창이 뜨지 않게 고쳐라(예: 가짜 앱을 임시 서명하거나, .app이 아닌 방식). 고친 뒤 **한 번만** 돌리고, 바로 CoreServicesUIAgent의 보이는 창이 0개인지 확인하라. 창이 떴으면 더 돌리지 말고 보고하라.
- test/confine-real.test.ts "원본 저장소: 1회차의 규칙으로는 실행된다(대조)"가 실패한다. mv_git=128이다. 평범한 파일로 샌드박스 밖에서 하면 되므로, 샌드박스 안의 어느 단계가 막는지 찾아라. 이미 다른 규칙이 막는 길이면 그 사실을 확인해 대조의 기대를 근거와 함께 고치고, 시험의 잘못이면 재현되게 고친다. 까닭을 모른 채 목록에서 빼지 마라. 새 공격을 찾는 일은 하지 않는다. 안전장치에 막히면 돌아가지 말고 적어라.
## 2. 새로 받아 설치하기
- 지금은 vendor와 spikes가 이 맥의 폴더로 가는 링크이고, vendor/phrases가 없으면 make-jackson.sh가 멈추고, 목소리 모델과 기준 음성은 프로젝트 밖(dev/voice-lab, dev/voices)에 있다. 받은 폴더에서 `scripts/install.sh` 하나로 준비물 확인 → 의존성 → 받아쓰기 → 목소리(파이썬 가상 환경, mlx-audio 0.6.13, 모델) → 앱 빌드까지 되게 하라. 다시 실행해도 안전하고, 이미 있는 것은 건너뛰고, 전역에 설치하지 않으며, 받을 양과 받는 곳을 먼저 알린다. 목소리는 건너뛸 수 있고 그때는 유나로 말한다.
- 저장소에 넣을 작은 자산(기준 음성 여섯, voices.json, 필요하면 저장한 말)을 프로젝트 안의 보통 폴더로 두고, 큰 모델과 빌드 결과는 넣지 않는다. 각 모델의 사용 조건(라이선스)을 출처에서 확인해 README에 적어라.
- .gitignore를 만든다: 링크(vendor, spikes, app/.build, daemon/node_modules), snapshots, .claude, config와 기록, 모델, 임시 파일. **대화 기록, app-log, metrics, 토큰이 들어가지 않는지** 올라갈 파일의 목록을 만들어 확인하라.
- 이 맥의 사용자 이름이 든 경로(27개 파일)를 코드에서는 계산하는 값으로, 문서에서는 ~ 나 예시로 바꾼다. 터미널 번호, 세션 폴더 이름도 정리한다. scripts/ack-hook.sh의 터미널 번호는 지금 이 맥에서 쓰이므로 동작을 깨지 말고 설정으로 뺀다. daemon/test/secrets.test.ts의 비밀 모양이 가짜인지 확인하고, GitHub의 비밀 검사에 걸릴 모양이면 실행할 때 이어 붙이게 바꾼다.
- 확인: 올라갈 파일만 새 임시 폴더에 복사하고, 다른 HOME(임시 폴더)로 install.sh를 돌려 본다. 큰 모델은 이미 있는 것을 가리키는 옵션으로 대신하고, 실제 받기는 주소와 크기만 확인한다. 하지 못한 것은 적는다.
- README의 설치 절을 새 방법으로 고친다.
## 제약
- 사용자가 지금 잭슨 앱(dev/jackson, 단축키 ctrl+shift+space)을 쓰고 있다. 그 앱, dev/jackson, dev/voices, dev/voice-lab을 바꾸거나 끄지 마라(읽기와 복사만). TTS 모델은 적재하지 않는다. 소리, 마이크, 로그인 항목, 전역 설치, git push, 외부 전송 금지.
- 명령은 단순하게 하나씩 쓴다. 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라. 전체 시험은 stt-real을 빼고 한 벌씩, 끝에 두 번.
- 기존 시험은 약하게 하지 않는다. 허위 보고는 불합격이다.
산출물: 코드, scripts/install.sh, .gitignore, README.md, docs/progress/github-ready.md(올라갈 파일 수와 크기, 뺀 것). worker_done에 두 시험의 까닭과 결과, 설치 확인의 결과, 남은 개인 정보가 있는지, 확인하지 못한 것을 적어라.
