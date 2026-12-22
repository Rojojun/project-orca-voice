# GitHub에 올릴 준비와 시험 둘

2026-12-23 · 기준: `tasks/080-github-ready.md` · 커밋과 푸시는 오케스트레이터가 한다

**먼저 알릴 것.** 첫 커밋 `2437eec`의 `scripts/install.sh`는 목소리를 넣어 설치하면 멈춘다(아래 "찾은 문제" 1). 이 문서와 함께 올라가는 것부터 된다.

## 시험 둘

| 시험 | 까닭 | 고친 것 | 결과 |
|---|---|---|---|
| `jackson.test.ts`가 "손상됨" 창을 띄움 | `.app` 안에 `/bin/sleep`을 복사해 실행했다. 번들과 서명이 맞지 않는다 | 진짜 `/bin/sleep`을 실행하고 `argv0`만 앱의 자리로 바꾼다. 스크립트는 `ps`의 글만 보므로 같은 것을 시험한다. `.app` 안의 파일은 비어 있고 실행하지 않는다. `ps`에 그 글이 나오는지 확인하는 단언을 더했다 | 한 번 돌려 6개 통과. CoreServicesUIAgent의 창 0개 |
| `confine-real.test.ts`의 "원본 저장소: 1회차의 규칙(대조)"에서 `mv_git=128` | **claude의 샌드박스가 스스로 막는다.** 작업 폴더 아래의 모든 `.git/config`와 `.git/hooks/` 안의 파일에 쓰지 못한다. 원본 저장소에서는 `.git`이 작업 폴더 안이라 `.git/mv_git/.git`도 걸려 `git init`이 끝난다. 새 작업 공간의 공용 `.git`은 밖이라 걸리지 않는다 | 원본에서는 `mv_git=128`을 기대하고, 새 작업 공간에서는 전처럼 실행되기를 기대한다. 까닭을 확인하는 시험을 하나 더했다: 우리 규칙을 모두 뺀 채 평범한 파일을 써서, 원본에서는 `config`와 `hooks/`만 막히고 작업 공간에서는 모두 되는지 본다. claude가 규칙을 바꾸면 이 시험이 실패한다 | 8개 통과 |

`mv_git`은 claude 2.1.356에서 확인했다. 처음 이 시험을 쓴 워커는 샌드박스 안이라 돌리지 못했으므로, 전에는 됐는지 알 수 없다.

## 설치

`scripts/install.sh` 하나로 준비물 확인, 의존성, 받아쓰기, 목소리, 앱 빌드를 한다. 쓰는 법과 받는 양은 `README.md`에 있다.

| 새 파일 | 하는 일 |
|---|---|
| `scripts/install.sh` | 설치. `--check`, `--no-voice`, `--yes`, `--voice-model`, `--stt-model` |
| `scripts/voice-requirements.txt`, `voice-pip.txt` | 파이썬 패키지 60개와 pip의 버전과 SHA-256 |
| `scripts/voice-model.tsv` | 목소리 모델 파일 13개의 SHA-256과 크기 |
| `scripts/node.sh` | node의 자리 찾기. `/opt/homebrew`가 아니어도 된다 |
| `assets/voices/`, `assets/phrases/` | 기준 음성 여섯과 목록(2MB), 잭슨의 저장한 말 60개(4MB) |

바꾼 것: `make-jackson.sh`는 `vendor/phrases`가 없어도 되고, 소스가 같으면 건너뛸 수 있다(`--if-changed`). `ack-hook.sh`의 터미널 번호는 `~/Library/Application Support/orca-voice/dev/speak/ack/terminal`로 옮겼고, 이 맥의 값을 적어 두었다. 오케스트레이터의 터미널이 바뀌면 이 파일을 고친다.

### 확인

올라갈 파일만 새 임시 폴더에 복사하고, 환경 변수를 비우고, 빈 HOME으로 돌렸다.

| 한 일 | 결과 |
|---|---|
| 터미널도 `--yes`도 없음, `n`이라고 답함, cmake와 Claude가 없음, 틀린 경로 | 이유를 말하고 아무것도 바꾸지 않음 |
| 처음부터 끝까지(큰 모델 둘은 있는 것을 복사) | 됨. npm 의존성, whisper.cpp, 파이썬 패키지는 실제로 받았다. 약 3분 |
| 새로 만든 받아쓰기로 기준 음성 적기 | 글이 맞음 |
| 그대로 다시 실행 | 11초. 모두 건너뛰고 설정과 기록이 같음 |
| `--no-voice` | 됨. 설정이 시스템 음성 |
| 그 뒤에 목소리 더하기 | 됨. 설정이 잭슨으로 바뀜. 모델의 작은 파일 11개는 실제로 받았고 하나는 끊긴 데서 이어 받음 |
| macOS 26에서 파이썬 패키지가 정해지는지 | 됨(pip에 26이라고 알려 주고 정하기만 함) |
| 큰 파일 둘과 받아쓰기 모델의 주소 | 크기와 SHA-256이 목록과 같음. 받지는 않음 |

### 찾은 문제

1. 변수 바로 뒤에 한글이 오면(`$MLX_AUDIO와`) UTF-8 환경의 zsh가 한글까지 이름으로 읽어 멈춘다. 고쳤고 다른 스크립트에는 없다.
2. 이 맥의 `mlx`는 macOS 27용이라 그 해시만 적으면 macOS 26에서 설치되지 않는다. 26용도 적었다.
3. pip 25.2는 mlx-audio의 조건을 읽다 죽는다. 23.2.1과 26.3.1은 된다. 가상 환경의 pip을 26.3.1로 먼저 맞춘다.
4. 이 맥의 `vendor`, `spikes`, `app/.build`, `daemon/node_modules`는 링크다. `.gitignore`의 무늬 끝에 `/`가 있으면 링크에는 걸리지 않는다. 앞서 있던 두 `.gitignore`도 고쳤다.

## 올라갈 파일

**530개, 약 10.8MB.** 가장 큰 파일은 `assets/voices/sohee.wav`(0.44MB)다. 소리(`assets/`)가 약 6MB, `reviews/` 약 150개, `tasks/` 49개다. `git ls-files -co --exclude-standard`로 셌다.

- **뺀 것**: 링크 넷, `snapshots`, `.claude`, `app/build`, 모델, 빌드 결과, 설정(`config.json`), 기록(`conversation.log`, `app-log.jsonl`, `metrics.jsonl`, `daemon-stderr.log`), 비밀 파일(`.env`, `*.pem`, `*.key`), 임시 파일. `git check-ignore`로 확인했다.
- **남긴 `.jsonl`과 `.log`**: `reviews/tools/channels/*.jsonl`은 평가자가 지어낸 물음에 대한 답이고, `reviews/tools/*/proj/logs/*.log` 둘은 지어낸 빌드 기록이다. 사용자의 대화가 아니다.
- **개인 정보**: 사용자 이름이 든 경로, 터미널 번호, 세션 폴더 이름은 없다. `SoT.md`에 GitHub 계정 이름과 "사용자의 다른 세션(예: 사진 정리)"이 있다. 이 파일은 오케스트레이터만 고치므로 두었다. 커밋에는 git의 이름과 메일이 남는다.
- **비밀 모양**: `secrets.test.ts`와 평가 도구의 키는 모두 지어낸 것이다(AWS의 하나는 AWS 문서의 예시). 통째로 적으면 GitHub의 검사에 걸릴 모양은 실행할 때 이어 붙인다. `reviews/tools/stage6/inject.ts`의 `sk_live_…`가 그런 것이었다. GitHub의 검사 자체는 돌려 보지 못했고, 잘 알려진 열여섯 가지 모양으로 찾아 0개다.

## 전체 시험

`stt-real.test.ts`를 뺀 40개 파일을 한 벌씩 두 번 돌렸다. 한 벌을 둘로 나눠 함께 돌렸고(파일 다섯씩), 도는 동안 코드가 같았다(해시로 확인). 타입 오류는 없다.

| | 1회 | 2회 |
|---|---|---|
| 720개 | 720 통과, 133초 | 720 통과, 133초 |

실패와 건너뜀은 0개다. 두 번 모두 끝난 뒤 CoreServicesUIAgent의 창이 0개였다. 새로 받은 폴더에서는 합성한 녹음이 없어 `approval.test.ts`의 시험 하나를 건너뛴다.

## 확인하지 못한 것

- 다른 맥, macOS 26, Homebrew의 파이썬 3.12에서의 설치. 모두 이 맥에서 했다.
- 큰 모델(574MB, 1.3GB, 0.7GB)을 실제로 받는 것.
- 새로 만든 앱을 켜는 것, 새 파이썬 환경으로 목소리 모델을 올려 말하는 것. 모델은 올리지 않고 부르는 모듈이 있는지만 보았다.
- 로그인하지 않은 Claude. 설치 스크립트는 로그인을 확인하지 않는다고 말한다.
- 경로를 고친 평가 도구 넷(`stt-approval-eval.py`, `guard-attack.sh`, `fix-fakes.py`, `screen-tab.py`)은 문법만 보고 돌리지 않았다.

## 남긴 것

- 설치를 확인한 임시 폴더(약 8GB). 그 안의 시험용 앱 둘은 켜지 않았고 지웠다.
- 전의 `jackson.test.ts`가 만든 가짜 앱 48개가 macOS의 앱 목록(LaunchServices)에 등록돼 있다. 시스템 임시 폴더에 있고 지우지 않았다. 고친 시험이 만든 것은 하나도 등록되지 않았다.
