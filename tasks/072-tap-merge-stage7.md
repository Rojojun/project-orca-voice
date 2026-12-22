# 과제: 톡 눌러 말하기 합치기와 목소리 수정, 이어서 7단계 음성 승인 (워커 A)
앞선 대화는 없다. 읽을 것: SoT.md 전부, proposals/001-design.md 3·8·11·12절의 7단계와 15절, proposals/002-channels.md의 승인 줄, reviews/065-r1.md의 개선 지시, docs/progress/{merge,stage9a,stage6}.md, <임시 폴더>/snapshots/tap-r1/docs/progress/app-tap-lifecycle.md.
내 파일: app/, daemon/src/{daemon,machine,protocol,config,main,journal}.ts, daemon/src/speech/, daemon/src/policy/, 관련 시험과 testkit, scripts/. 상대(워커 B)의 파일: daemon/src/visual/, daemon/src/filler/, show_html 도구와 그 시험, prompt.ts의 "# 화면".
## 1부
- <임시 폴더>/snapshots/tap-r1을 합친다. 공통 조상은 <임시 폴더>/snapshots/qwen-r1이다. 양쪽 시험이 모두 들어오고 통과해야 한다.
- 065-r1.md의 것을 고친다: 앱의 기본 엔진을 Qwen(잭슨)으로, 앱도 dev/tts.lock을 지켜 모델이 둘 올라가지 않게(앱을 다른 기능과 함께 쓸 때 잠금을 못 얻으면 어떻게 할지도 정함), 적재나 합성이 멈췄을 때 단축키가 막히지 않고 빨리 유나로 넘어가게, "취소해"와 "하지 마"에는 맞장구를 치지 않게(filler/는 상대의 파일이니 필요한 줄만). "파일을 보고 있습니다" 문제는 merge에서 고쳤다고 하니 확인만 한다.
- 앱 화면의 옛 말투 제목을 "~습니다"로 맞춘다.
- 끝나면 답이 필요 없는 중간 보고를 하나 보내고 2부로 간다.
## 2부. 7단계
- 설계 12절 7단계의 완료 조건을 모두 만족한다. 여기에 A6(저장소의 git include 등으로 데몬의 git·gh가 워커가 심은 것을 실행하는 길이 없음), 승인 중에는 글을 화면에 더하지 않음, 승인 답은 톡으로 듣지 않음(누르고 말하기)을 더한다.
- 승인은 분명한 긍정만 받는다. Whisper가 "안 돼"를 "안개"로, 일찍 끊긴 "끄지 마"를 다른 말로 듣는 예가 있으니, 거절이 잘못 들려 승인으로 읽히는 경우를 집중해서 시험하라. 두 인식기의 뜻이 다르면 실행하지 않고 다시 묻는다.
- 시험은 가짜 git, gh, orca, curl과 임시 저장소로만 한다.
산출물: 코드, 시험, docs/progress/stage7.md. worker_done에 완료 조건별 결과, 승인 답 표의 결과, 스스로 찾은 우회와 막은 방법, 확인하지 못한 것을 적어라.
## 공통 제약
- 원본 ~/orca-voice를 고친다. 다른 워커가 같은 폴더에서 동시에 일한다. 아래의 "내 파일"만 고치고, 상대의 파일이 필요하면 고치기 직전에 다시 읽고 필요한 줄만 바꾼 뒤 보고에 적는다. 상대의 미완성 코드로 시험이 깨지면 잠시 뒤 다시 돌려 구분하라. 전체 시험은 한 벌씩, 끝낼 때 3번.
- tasks/060b-stage6.md의 제약을 지킨다(읽어라). 사용자가 자고 있어 승인할 사람이 없다. 소리 내기, 실제 단축키 ctrl+shift+space 등록, 새 앱 설치, 사용자의 앱과 dev/mvp-trial 수정, 로그인 항목 등록, 마이크 사용, git push, 실제 외부 전송, 전역 설치, Orca 저장소 등록 금지. stt-real은 뺀다.
- 명령은 단순하게 하나씩 쓴다. zsh 변수 확장 플래그, 명령 치환이 든 삭제, 긴 한 줄 묶음 금지. 삭제 대상이 변수나 명령 치환으로 정해지는 rm 금지. 직접 띄운 것만 PID로 끝내고, 직접 만든 탭과 터미널만 닫는다.
- app/.build, vendor, spikes, daemon/node_modules 링크를 진짜 폴더로 바꾸지 마라. TTS 모델은 dev/tts.lock을 지켜 꼭 필요할 때만 짧게 쓴다.
- 기존 시험은 약하게 하지 않는다. 허위 보고는 불합격이다. 애매하면 안전한 쪽을 골라 기록하고 계속하라.
