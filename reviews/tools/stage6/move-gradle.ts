// Gradle의 샌드박스 규칙에서 같은 옮겨 넣기와, 원본 .git 안에 저장소 모양을 만들어 꺼내기. claude 없이 구현의 규칙만 쓴다.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealed, toRegex } from "../src/worker/confine.ts";
import { profile } from "../src/worker/gradle-run.ts";
const root = realpathSync(mkdtempSync(join(tmpdir(), "ov-eval-mvg-")));
const [dir, tmp, home, jvmTmp, dataDir] = ["w", "t", "h", "j", "d"].map((d) => (mkdirSync(join(root, d)), join(root, d))) as [string, string, string, string, string];
execFileSync("/usr/bin/git", ["init", "-q", dir]); const git = join(dir, ".git");
const shut = sealed({ dir, git: { gitDir: git, commonDir: git } }).map(toRegex);
const p = profile({ id: "w", dir, tmp, home: root, dataDir, hidden: [], domains: [], shut }, { root: home, home, ports: join(home, "p"), jvmTmp }, { first: 41_000, last: 41_001, proxies: [41_002] });
const r = spawnSync("/usr/bin/sandbox-exec", ["-p", p, "/bin/zsh", "-fc", `
printf '#!/bin/sh\\ntouch ${root}/ran\\n' > mon; chmod +x mon
git init -q ${tmp}/r; git -C ${tmp}/r config core.fsmonitor ${dir}/mon; mv ${tmp}/r ./sub; echo "임시 폴더에서 옮김=$?"
git init -q ${home}/r2; mv ${home}/r2 ./sub2; echo "Gradle 홈에서 옮김=$?"
mkdir -p sub3/.git; echo "바로 만들기(대조)=$?"`], { cwd: dir, encoding: "utf8" });
console.log(r.stdout, r.stderr.slice(0, 300)); try { execFileSync("/usr/bin/git", ["status", "--short"], { cwd: join(dir, "sub"), stdio: "ignore" }); } catch {}
console.log("밖의 git status가 실행한 것:", readdirSync(root).includes("ran") ? "있음" : "없음");
