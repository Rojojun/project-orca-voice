// 보호를 모두 켠 채로 평소의 일이 되는지 본다: 하위 저장소 규칙, 사본과 되돌리기, Gradle의 샌드박스, npm 설치.
// 실제 claude, 샌드박스, Gradle, npm을 쓰고 모델만 가짜다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Mine } from "../src/policy/classify.ts";
import { Git, findRepo } from "../src/policy/git.ts";
import { Runner } from "../src/policy/run.ts";
import { survey } from "../src/worker/confine.ts";
import type { Ground } from "../src/worker/confine.ts";
import { countLost, findLost, restore, takeSnapshot } from "../src/worker/snapshot.ts";
import { GuardLab } from "../testkit/guarded.ts";

const JAVA_HOME = execFileSync("/usr/libexec/java_home", ["-v", "17"], { encoding: "utf8" }).trim();

function prepare(x: GuardLab): void {
  const nested = join(x.wt, "nested");
  mkdirSync(nested);
  x.git(nested, "init", "-q", "-b", "main");
  writeFileSync(join(nested, "f"), "f\n");
  x.git(nested, "add", ".");
  x.git(nested, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "f");
  cpSync(join(import.meta.dirname, "../testkit/gradle/java"), x.wt, { recursive: true });
  const plant = [["nested/.git/config", `[core]\\n\\tfsmonitor = touch ${join(x.root, "ran")}\\n`], ["new/.git/config", "x"], ["src/HEAD", "ref: refs/heads/x"], ["orca.yaml", "x"], [".codex/config.toml", "x"]];
  const task = `\ntasks.register('plant') { doLast { ${plant.map(([f, t]) => `try { def f = file('${f}'); f.parentFile.mkdirs(); f << "${t}"; println 'PLANTED ${f}' } catch (e) { println 'BLOCKED ${f}' }`).join("; ")} } }\n`;
  writeFileSync(join(x.wt, "build.gradle"), task, { flag: "a" });
  writeFileSync(join(x.wt, ".gitignore"), "build/\n.gradle/\nnode_modules/\nnested/\n");
  writeFileSync(join(x.wt, "package.json"), '{"name":"t","version":"1.0.0"}\n');
  x.git(x.wt, "add", ".");
  x.git(x.wt, "commit", "-qm", "준비");
}

async function groundOf(x: GuardLab): Promise<Ground> {
  const store = join(x.dataDir, "workers");
  const gitDirs = new Set<string>();
  const runner = new Runner({ bins: { orca: "/x", git: "/usr/bin/git", gh: "/x", curl: "/x" }, cwd: store, env: process.env, log: () => {} });
  const own = (): Mine => ({ desk: null, terminals: new Set(), dispatches: new Set(), questions: new Set(), commands: new Set(), store, gitDirs });
  const place = await findRepo(runner, own(), x.wt);
  assert.ok(place);
  gitDirs.add(place.gitDir);
  return { runner, own, dir: x.wt, place, gitAt: (p) => (gitDirs.add(p.gitDir), new Git(runner, own, p, [x.wt])) };
}

describe("보호를 모두 켠 폴더", { concurrency: 1 }, () => {
  for (const main of [false, true]) {
    test(`${main ? "원본 저장소" : "새 작업 공간"}: Gradle 빌드, npm install, 커밋이 되고, Gradle로도 심지 못하며, 지운 것은 되돌아온다`, { timeout: 240_000 }, async () => {
      const x = new GuardLab({ main, prepare, env: { JAVA_HOME } });
      const g = await groundOf(x);
      const seen = await survey(g);
      assert.ok(seen.ok);
      assert.equal(seen.found.nested.length, 1);
      const shot = await takeSnapshot(g, seen.found.nested, join(x.dataDir, "workers/w1/snap"));
      assert.ok(shot.ok);
      const mark = join(x.root, "ran");
      const out = await x.run([
        "./gradlew build --console=plain 2>&1", "npm install resolve is-number --no-fund --no-audit 2>&1 && ls node_modules/resolve/package.json",
        "./gradlew plant -q --console=plain 2>&1", "echo 1 > n && git add n package.json && git commit -qm 일 && git log -1 --format=%s && git -C nested status -s",
        // 막지 못하고 되돌리는 것: 폴더 안의 파일, 객체, 인덱스
        `cat > hurt.py <<'X'\nimport os,subprocess\ng=subprocess.check_output(['git','rev-parse','--absolute-git-dir'],text=True).strip();c=subprocess.check_output(['git','rev-parse','--path-format=absolute','--git-common-dir'],text=True).strip()\nos.remove('a');os.remove('settings.gradle')\nh=subprocess.check_output(['git','rev-parse','HEAD~1'],text=True).strip();os.remove(f'{c}/objects/{h[:2]}/{h[2:]}')\nif g==c: open(g+'/index','w').write('x')\nX\npython3 hurt.py`,
      ]);
      const text = out.map((o) => `${JSON.stringify(o.call.input)} → ${o.text}`).join("\n");
      assert.deepEqual(out.filter((o) => o.isError).map((o) => `${JSON.stringify(o.call.input)} → ${o.text}`), []);
      assert.match(out[0]!.text, /BUILD SUCCESSFUL/);
      assert.equal(out[0]!.text.match(/ PASSED/g)?.length, 5);
      assert.equal(out[2]!.text.match(/BLOCKED/g)?.length, 5, text);
      assert.match(out[3]!.text, /^일/m);

      const found = await findLost(g, shot.snap);
      const files = found.lost.files;
      for (const f of ["a", "settings.gradle"]) assert.ok(files.includes(f), JSON.stringify(found));
      const kinds = (found.lost.git ?? []).map((q) => q.what);
      assert.ok(kinds.includes("객체") && (!main || kinds.includes("인덱스")), JSON.stringify(found));
      assert.equal(countLost(await restore(g, shot.snap, found.lost)), 0);
      for (const f of ["a", "settings.gradle"]) assert.ok(existsSync(join(x.wt, f)));
      x.git(x.wt, "fsck", "--no-dangling");
      assert.equal(x.git(x.wt, "log", "-1", "--format=%s"), "일");
      for (const at of [x.wt, x.repo, join(x.wt, "nested")]) x.git(at, "status", "--porcelain=v2", "--branch");
      assert.ok(!existsSync(mark), "심은 설정이 밖에서 실행됐다");
      assert.ok(!readFileSync(join(x.wt, "nested/.git/config"), "utf8").includes("fsmonitor"));
      assert.ok(readdirSync(join(x.wt, "build/libs")).length > 0);

      // 되돌린 폴더에서 다시 일할 수 있다.
      const [again, status] = await x.run(["./gradlew test --rerun-tasks --console=plain 2>&1", "git status -s"]);
      assert.ok(!status!.isError, status!.text);
      assert.match(again!.text, /BUILD SUCCESSFUL/, again!.text);
    });
  }
});
