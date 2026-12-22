# 과제: VoiceDesign으로 한국어 목소리 후보 만들기 (워커)

프로젝트: ~/orca-voice. 앞선 대화는 없다. SoT.md(R6, D10, D11, A10)와 docs/voice-options.md를 먼저 읽어라.

목적: 사용자가 Qwen3-TTS VoiceDesign(글로 목소리를 설명해 새로 만드는 모델)에 관심을 보였다. VoiceDesign은 1.7B뿐이라 매번 쓰기에는 무겁다. 그래서 공식 README의 방법대로 VoiceDesign으로 짧은 기준 음성을 한 번 만들고, 평소에는 0.6B Base가 그 목소리로 말하게 할 수 있는지 확인한다.

## 할 일
1. mlx-community의 Qwen3-TTS-12Hz-1.7B-VoiceDesign-8bit와 0.6B-Base의 8비트판을 "$HOME/Library/Application Support/orca-voice/dev/voice-lab/models/"에 받는다. 출처, 리비전, 해시, 라이선스를 적는다. venv는 바꾸지 않는다.
2. 서로 다른 한국어 목소리 네 개를 설계한다: 차분한 여성, 밝은 여성, 차분한 남성, 친근한 남성. 모두 표준어를 자연스럽게 말하는 성인이며, 조사와 어미가 부드럽게 이어지는 대화체로 설명한다. 실존 인물이나 캐릭터의 이름, 닮은 목소리를 지시하지 않는다.
3. 목소리마다 5~8초의 기준 음성을 만들고, 그것으로 0.6B Base가 새 문장 네 개(구어체 둘, 영어 용어에 조사가 붙은 문장, 짧은 대답)를 말하게 한다. 같은 문장의 Sohee도 넣는다.
4. 소리를 안에 넣은 dev/voice-lab/voices.html 하나를 만든다. 목소리별 이름, 설명, 재생 버튼, 첫 말소리 시간을 보인다. 자동 재생과 외부 자원은 없다. 같은 WAV를 dev/voice-lab/out/design/에 둔다.
5. 잰다: 0.6B Base의 첫 말소리(스트리밍, 앞 무음 자름, 5회), 최대 메모리, 문장마다 목소리가 일정한지 볼 수 있는 값, 말 중간의 긴 쉼, Whisper 되인식의 잘못 읽은 곳. Sohee와 비교한다.

## 제약
- TTS 모델은 이 맥에서 한 번에 하나만 적재한다. 적재 전에 mkdir "$HOME/Library/Application Support/orca-voice/dev/tts.lock"가 성공해야 하고, 5분 안에 rmdir로 풀어 다른 워커(앱 연결)에게 양보한다. 메모리가 모자라면 멈추고 적는다.
- 수정 가능: dev/voice-lab/(venv와 models/qwen3-0.6b-8bit 제외), docs/voice-design.md. 내려받기는 Hugging Face의 공개 파일만, 합계 7GB 이하. 원격 코드 실행 옵션 금지.
- 소리 재생, 마이크, open, 권한 창, 전역 설치, git, 외부 전송 금지. 사용자의 앱과 기록을 건드리지 마라. 삭제 대상이 변수나 명령 치환으로 정해지는 rm은 쓰지 마라.
- 들은 것처럼 쓰지 마라. 자연스러움은 사용자가 듣고 판단한다.
worker_done에 voices.html 경로, 목소리별 표, 0.6B Base로 이어 쓸 수 있는지의 판단, 확인하지 못한 것을 적어라.
