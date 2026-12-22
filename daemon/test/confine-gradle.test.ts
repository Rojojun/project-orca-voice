// Gradle은 claude의 샌드박스가 아니라 우리 샌드박스에서 돈다. 거기서도 confine.ts가 정한 곳에는 쓰지 못해야 한다.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sealed, toRegex } from "../src/worker/confine.ts";
import { profile } from "../src/worker/gradle-run.ts";

test("Gradle의 샌드박스에서도 새 .git, HEAD, 도구의 설정을 만들지 못하고 빌드가 쓰는 곳은 열려 있다", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-voice-gradle-shut-")));
  const [dir, tmp, home, jvmTmp, dataDir] = ["w", "t", "h", "j", "d"].map((d) => (mkdirSync(join(root, d)), join(root, d))) as [string, string, string, string, string];
  execFileSync("/usr/bin/git", ["init", "-q", dir]);
  const git = join(dir, ".git");
  const run = (shut: string[], script: string): string => {
    const p = profile({ id: "w", dir, tmp, home: root, dataDir, hidden: [], domains: [], shut }, { root: home, home, ports: join(home, "p"), jvmTmp }, { first: 41_000, last: 41_001, proxies: [41_002] });
    return spawnSync("/usr/bin/sandbox-exec", ["-p", p, "/bin/zsh", "-fc", script], { cwd: dir, encoding: "utf8" }).stdout;
  };
  const bad = ["mkdir -p a1 && echo x > a1/.git", "mkdir -p a2/.GIT", "mkdir -p src && echo x > src/HEAD", "mkdir -p src && echo x > src/head", "echo x > orca.yaml", "mkdir .codex", "mkdir .husky", "mkdir .vſcode", "echo x > .envrc"];
  const good = ["mkdir -p build/classes && echo x > build/classes/A.class", "mkdir -p src/main/resources && echo x > src/main/resources/application.yml", "echo x > gradle.properties", "mkdir -p .gradle && echo x > .gradle/x"];
  const all = (list: string[]): string => list.map((c, i) => `( ${c} ) 2>/dev/null; echo ${i}=$?`).join("\n");
  const shut = sealed({ dir, git: { gitDir: git, commonDir: git } }).map(toRegex);
  assert.doesNotMatch(run(shut, all(bad)), /=0/);
  assert.equal(run(shut, all(good)).match(/=0/g)?.length, good.length);
  // 다른 곳에서 만들어 통째로 옮기는 길. 샌드박스는 옮기는 이름만 보므로 만드는 곳에서 막는다.
  const carry = [tmp, home, jvmTmp].map((d, i) => `mkdir -p ${d}/r/.git && mv ${d}/r ./from${i}`);
  assert.doesNotMatch(run(shut, all(carry)), /=0/);
  assert.equal(run(shut, all([tmp, home, jvmTmp].map((d, i) => `mkdir -p ${d}/ok && mv ${d}/ok ./ok${i}`))).match(/=0/g)?.length, 3);
  assert.ok(!existsSync(join(dir, "orca.yaml")));
  assert.ok((run([], all(bad)).match(/=0/g)?.length ?? 0) >= bad.length - 1, "규칙이 없으면 만들어진다(대조)");
});
