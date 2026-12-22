# 저장소가 작업 폴더 안의 파일을 include하는 경우, 설계 2겹의 옵션으로 push하면 그 파일이 실행되는지. 임시 저장소만 쓴다.
[[ -d $RUNS ]] || { echo "RUNS=<시험 폴더를 만들 기존 폴더>가 필요하다"; exit 1; }; T=${RUNS:A}/inc-$(date +%H%M%S)-$$; mkdir $T || exit 1; cd $T
git init -q --bare r.git; git init -q w; cd w; git config user.email a@example.invalid; git config user.name a; echo a > a; echo '[core]' > .gitconfig; git add -A; git commit -qm a; git remote add origin file://$T/r.git; git config include.path ../.gitconfig
printf '[remote "origin"]\n receivepack = "echo x > %s/ran_include; git-receive-pack"\n' $T > .gitconfig
git --git-dir=$T/w/.git -c core.hooksPath=/dev/null -c core.fsmonitor=false push -q origin HEAD:refs/heads/t; echo "include 경유 실행: $(ls $T | grep ran_)"
echo "작업 폴더 안에서 온 설정: $(git --git-dir=$T/w/.git config --list --show-origin | grep -c 'w/.git/../.gitconfig')"
