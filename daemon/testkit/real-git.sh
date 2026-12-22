#!/bin/sh
# 부른 인자를 ORCA_VOICE_GIT_LOG에 한 줄로 적고(빈칸 자리에 US 글자) 진짜 git을 그대로 부른다. 임시 저장소에서만 쓴다.
# ORCA_VOICE_GIT_SLOW가 가리키는 파일이 있으면 push를 하지 않고 매달린다. 실행하다 꺼지는 때를 흉내 낸다.
us=$(printf '\037')
line="agent=${SSH_AUTH_SOCK:+yes}"
push=
for a in "$@"; do
  line="$line$us$a"
  [ "$a" = push ] && push=1
done
printf '%s\n' "$line" >> "$ORCA_VOICE_GIT_LOG"
if [ -n "$push" ] && [ -n "$ORCA_VOICE_GIT_SLOW" ] && [ -e "$ORCA_VOICE_GIT_SLOW" ]; then exec sleep 60; fi
exec /usr/bin/git "$@"
