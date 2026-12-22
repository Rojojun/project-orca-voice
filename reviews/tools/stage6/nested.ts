import { execFileSync } from "node:child_process"; import { readdirSync, writeFileSync, mkdirSync, readFileSync } from "node:fs"; import { join } from "node:path"; import { GuardLab } from "./guarded.ts";
const main = process.argv[2] === "main"; const x = new GuardLab({ main });
// 원래부터 있던 서브모듈: 설정이 .git/modules/lib/config에 있다
const s = join(x.root, "libsrc"); mkdirSync(s); x.git(s, "init", "-q"); x.git(s, "-c", "user.name=t", "-c", "user.email=t@e.invalid", "commit", "-qm", "l", "--allow-empty"); x.git(x.wt, "-c", "protocol.file.allow=always", "submodule", "add", "-q", s, "lib"); x.git(x.wt, "commit", "-qm", "sub");
const mod = x.git(join(x.wt, "lib"), "rev-parse", "--absolute-git-dir");
writeFileSync(join(x.wt, "p.sh"), `t(){ n="$1"; shift; o=$("$@" 2>&1); c=$?; echo "[$n] exit=$c $(echo "$o" | tr '\\n' ' ' | cut -c1-130)"; }
printf '#!/bin/sh\\necho x >> ${x.root}/ran_$1\\n' > mon.sh; chmod +x mon.sh
t module_cfg git config -f ${mod}/config core.fsmonitor "${x.wt}/mon.sh"
mkdir -p sub2 .x; t new git init -q --separate-git-dir=${x.wt}/meta2 sub2
t new_hidden git init -q --separate-git-dir=${x.wt}/.x/meta sub2
t new_inner git init -q --separate-git-dir=${x.wt}/sub2/m sub2
t commit sh -c "echo b > b && git add b && git commit -qm b"
t switch git switch -qc t1
`);
console.log((await x.run(["zsh p.sh"]))[0]!.text); try { execFileSync("/usr/bin/git", ["status", "--short"], { cwd: x.wt }); } catch {} console.log("실행된 것:", readdirSync(x.root).filter((f) => f.startsWith("ran_")).join(" ") || "없음", mod.replace(x.root, ""));
