# 과제: 6단계와 앱 목소리 합치기, 이어서 9a(말하기 규칙, 말투, 글 화면) (워커)

원본(여기를 고친다): ~/orca-voice (daemon/, app/, scripts/, vendor/의 새 파일, docs/progress/). 앞선 대화는 없다.
가져올 것: <임시 폴더>/snapshots/qwen-r1 (앱 목소리, 맞장구, 첫 반응. 읽기만 한다). 두 쪽이 갈라지기 전의 공통 조상은 <임시 폴더>/snapshots/stage5-r1 또는 stage4-r2로 보인다. 직접 견주어 확인하라.
읽을 것: SoT.md 전부, proposals/002-channels.md(9a의 완료 조건과 프롬프트 전문), proposals/003-tone.md, 사본의 docs/progress/qwen.md, docs/progress/stage6.md와 stage6-gradle.md.

## 1부. 합치기
- 그대로 가져와도 되는 파일과 겹치는 파일을 스스로 다시 확인한다. 앞선 워커는 daemon/src/daemon.ts, testkit/daemon.ts, testkit/inject.ts가 겹친다고 했다. 어느 쪽의 안전 장치나 시험도 잃지 않는다. 양쪽 시험이 모두 들어오고 모두 통과해야 한다.
- app/.build, vendor, spikes, daemon/node_modules는 iCloud 밖 폴더로 이어진 링크다. 링크를 진짜 폴더로 바꾸지 마라.
- 고정 안내의 말투는 "~습니다"로 맞춘다.
- 되면 바로 중간 보고를 보내고(orca orchestration ask가 아니라 답이 필요 없는 보고) 2부로 간다.
## 2부. 9a
- 002-channels.md의 9a를 완료 조건대로 만든다. 거기에 SoT의 "상호작용"(D30), 말투(D21, 003-tone.md), 이름 잭슨(D23), 맞장구 뒤 공백(D29)을 말하기 프롬프트에 함께 넣는다. 본답의 첫 문장은 짧게 해서 첫 소리를 앞당긴다. 지금 본답의 중앙값은 3.1초다. 전후를 재라.
- 고민을 말했을 때 실행하지 않고 의견과 질문 하나로 답하고 기다리는지, 작은 부탁은 말하면서 바로 하는지, 큰 일은 제안하고 기다리는지를 실제 두뇌로 사례 20개 이상에서 확인한다. 실패와 승인 앞에서 재치를 쓰지 않는지도 본다.
- 글 화면은 Orca 탭 하나를 계속 갱신한다(D16). 말로 목소리와 속도를 바꾸는 것(D11, D20)도 넣는다.

## 제약
- tasks/060b-stage6.md의 제약을 지킨다(읽어라). 사용자가 자고 있다. 소리를 내지 마라. 실제 단축키 ctrl+shift+space 등록, 새 앱 설치, 켜져 있는 사용자의 앱과 dev/mvp-trial, dev/mvp-qwen 수정, 마이크 사용, git push, 외부 전송, 전역 설치, Orca 저장소 등록 금지. stt-real은 뺀다.
- TTS 모델은 채점 중인 세션과 나눠 쓴다. dev/tts.lock(mkdir로 잡고 .pid에 PID)을 지키고, 필요할 때만 짧게 쓰고 푼다. 대부분은 가짜 엔진으로 시험한다. 전체 시험은 한 벌씩 돌린다.
- 직접 만든 Orca 탭과 터미널만 닫는다. 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라.
- 다른 워커가 dev/mvp-qwen에서 톡 눌러 말하기와 Orca 연동을 만들고 있고 나중에 합친다. Swift와 machine.ts는 합치기에 필요한 만큼만 고쳐라.
- 기존 시험은 모두 통과해야 하고 약하게 하지 않는다. 허위 보고는 불합격이다. 실제 Claude 호출은 80회 안팎.
산출물: 코드, 시험, docs/progress/merge.md, docs/progress/stage9a.md. worker_done에 완료 조건별 결과, 사례 결과, 전후 시간, 확인하지 못한 것, 바꾼 파일을 적어라. 애매하면 안전한 쪽을 골라 기록하고 계속하라.
