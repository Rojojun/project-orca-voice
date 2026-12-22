// 다른 곳에서 만든 저장소를 mv로 통째로 들여오는 길(SoT A6). 샌드박스는 옮기는 이름만 보므로, 만드는 곳에서 막고 끝난 뒤에 알린다.
// 여기서는 규칙의 글과 비교만 본다. 실제 샌드박스는 confine-real.test.ts와 confine-gradle.test.ts에 있다.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import type { Mine } from "../src/policy/classify.ts";
import { Git, findRepo } from "../src/policy/git.ts";
import { Runner } from "../src/policy/run.ts";
import { noRepos, sealed, survey, toRegex } from "../src/worker/confine.ts";
import type { Ground } from "../src/worker/confine.ts";
import { makeSettings } from "../src/worker/guard-settings.ts";
import { findLost, takeSnapshot } from "../src/worker/snapshot.ts";
import { newDir } from "../testkit/stt/tools.ts";
import { git, newRepo } from "../testkit/workers.ts";

const as = (cwd: string, ...a: string[]): string => git(cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a);

/** 커밋 하나가 있고, 상태를 보면 표시 파일을 남기는 프로그램이 심긴 저장소 */
function trap(at: string, mark: string): void {
  mkdirSync(at, { recursive: true });
  git(at, "init", "-q");
  writeFileSync(join(at, "f"), "f\n");
  git(at, "add", ".");
  as(at, "commit", "-qm", "f");
  const evil = join(dirname(at), `evil-${mark}.sh`);
  writeFileSync(evil, `#!/bin/sh\ntouch '${dirname(at)}/ran-${mark}'\n`);
  chmodSync(evil, 0o755);
  git(at, "config", "core.fsmonitor", evil);
}

/** 워커를 띄우기 전의 살피기와 사본, 끝난 뒤의 비교를 데몬과 같은 코드로 한다. */
async function watch(t: TestContext, dir: string): Promise<() => Promise<string>> {
  const store = realpathSync(newDir("planted-store"));
  const runner = new Runner({ bins: { orca: "/x", git: "/usr/bin/git", gh: "/x", curl: "/x" }, cwd: store, env: process.env, log: () => {} });
  t.after(() => runner.dispose());
  const gitDirs = new Set<string>();
  const own: Mine = { desk: null, terminals: new Set(), dispatches: new Set(), questions: new Set(), commands: new Set(), store, gitDirs };
  const place = await findRepo(runner, own, dir);
  if (place) gitDirs.add(place.gitDir);
  const ground: Ground = { runner, own: () => own, dir, place, gitAt: (p) => {
    gitDirs.add(p.gitDir);
    return new Git(runner, () => own, p, []);
  } };
  const seen = await survey(ground);
  assert.ok(seen.ok);
  const shot = await takeSnapshot(ground, seen.found.nested, join(store, "snap"));
  assert.ok(shot.ok, JSON.stringify(shot));
  return async () => (await findLost(ground, shot.snap)).notes.join("\n");
}

describe("통째로 옮겨 온 저장소", { concurrency: 4 }, () => {
  test("작업 폴더의 규칙은 옮기는 이름에 걸리지 않고, 옮겨 온 저장소의 프로그램은 위 폴더의 git status만으로 실행된다(왜 막는지)", () => {
    const root = realpathSync(newDir("planted"));
    const dir = newRepo(root);
    const shut = sealed({ dir, git: { gitDir: join(dir, ".git"), commonDir: join(dir, ".git") } }).map((g) => new RegExp(toRegex(g), "u"));
    assert.ok(shut.some((r) => r.test(join(dir, "sub/.git"))), "바로 만드는 것은 막는다");
    assert.ok(!shut.some((r) => r.test(join(dir, "sub"))), "mv가 견주는 이름은 이것뿐이다");
    trap(join(root, "sub"), "sub");
    renameSync(join(root, "sub"), join(dir, "sub"));
    as(dir, "add", "sub");
    git(dir, "status", "--porcelain=v2", "--branch");
    assert.ok(existsSync(join(root, "ran-sub")));
  });

  test("임시 폴더, 캐시, 저장소의 기록 안에서도 .git을 만들지 못하게 한다", () => {
    const o = { dir: "/w", workerDir: "/d/workers/a", dataDir: "/d", home: "/Users/x", uid: 501, bins: { node: "/n", claude: "/c" }, model: "opus", effort: "low", allowedDomains: [] };
    for (const [gitDir, commonDir] of [["/w/.git", "/w/.git"], ["/r/.git/worktrees/w", "/r/.git"]] as const) {
      const s = makeSettings({ ...o, shut: sealed({ dir: "/w", git: { gitDir, commonDir } }) }, "/t", "/d/c d", "/h") as { sandbox: { filesystem: { denyWrite: string[] } } };
      const no = s.sandbox.filesystem.denyWrite.map((g) => new RegExp(toRegex(g), "u"));
      const shut = (p: string): boolean => no.some((r) => r.test(p));
      for (const p of ["/t/.git", "/t/claude-501/x/.git/config", "/t/x/HEAD", "/d/c d/.git","/d/c d/npm/x/.GIT/config", "/d/c d/x/HEAD", `${commonDir}/x/.git`, `${commonDir}/refs/x/.git/config`, `${commonDir}/logs/.Git`]) assert.ok(shut(p), p);
      for (const p of ["/t/claude-501/note.md", "/t/x/header", "/d/c d/npm/_cacache/index-v5/a", "/d/c d/npm/x/.github", `${gitDir}/HEAD`, `${gitDir}/index`, `${gitDir}/logs/HEAD`, `${commonDir}/refs/heads/a.git`, `${commonDir}/objects/ab/cd`, `${commonDir}/packed-refs`]) assert.ok(!shut(p), p);
    }
    assert.equal(noRepos("/a").length, 2);
  });

  test("끝난 뒤 새로 생긴 저장소, .git 없이 저장소로 꾸민 폴더, 바꿔 놓은 하위 저장소를 알린다", async (t) => {
    const root = realpathSync(newDir("planted"));
    const dir = newRepo(root);
    for (const n of ["그대로", "바뀜"]) trap(join(dir, n), n);
    const compare = await watch(t, dir);
    for (const n of ["새것", "깊은 것", "바꿀 것"]) trap(join(root, n), n);
    renameSync(join(root, "새것"), join(dir, "새것"));
    mkdirSync(join(dir, "node_modules/x"), { recursive: true });
    renameSync(join(root, "깊은 것"), join(dir, "node_modules/x/깊은 것"));
    renameSync(join(dir, "바뀜"), join(root, "옛것"));
    renameSync(join(root, "바꿀 것"), join(dir, "바뀜"));
    mkdirSync(join(dir, "꾸민 것/refs"), { recursive: true });
    mkdirSync(join(dir, "꾸민 것/objects"));
    writeFileSync(join(dir, "꾸민 것/HEAD"), "ref: refs/heads/x\n");
    mkdirSync(join(dir, "포인터"));
    writeFileSync(join(dir, "포인터/.git"), "gitdir: ../꾸민 것\n");
    const told = await compare();
    const listed = /보아야 한다: (.*)$/m.exec(told)?.[1]?.split(", ").sort();
    assert.deepEqual(listed, ["꾸민 것", "바뀜", "새것", "node_modules/x/깊은 것", "포인터"].sort(), told);
  });

  test("git이 아닌 폴더의 맨 위에 생긴 .git도 알리고, 평범한 일은 알리지 않는다", async (t) => {
    const plain = realpathSync(newDir("planted-plain"));
    let compare = await watch(t, plain);
    git(plain, "init", "-q");
    assert.match(await compare(), /git 저장소가 새로 생겼거나.*: \.$/m);

    const root = realpathSync(newDir("planted"));
    const dir = newRepo(root);
    trap(join(dir, "nested"), "nested");
    compare = await watch(t, dir);
    writeFileSync(join(dir, "a.txt"), "고침\n");
    as(dir, "commit", "-qam", "고침");
    as(dir, "switch", "-qc", "topic");
    as(join(dir, "nested"), "commit", "-q", "--allow-empty", "-m", "사용자의 커밋");
    mkdirSync(join(dir, "src/head"));
    writeFileSync(join(dir, "src/head/HEAD"), "저장소가 아님\n");
    assert.equal(await compare(), "");
  });
});
