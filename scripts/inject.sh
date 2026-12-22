#!/bin/zsh
# 마이크 대신 WAV를 넣어 실제 음성 인식, 실제 Claude와 대화하고 재생 기록을 출력한다. 소리는 나지 않는다.
#   scripts/inject.sh a.wav b.wav            차례로 말하기
#   scripts/inject.sh a.wav @1500:b.wav      답변이 들리기 시작하고 1.5초 뒤에 끼어들기
# 자세한 옵션은 인자 없이 실행하면 나온다.
source "${0:A:h}/node.sh"
find_node "${ORCA_VOICE_CONFIG:-}"
exec "$NODE" "${0:A:h:h}/daemon/testkit/inject.ts" "$@"
