// 되돌리기의 경합과 git 기록의 손상(설계 8절 4겹). git, cp, sandbox-exec는 진짜이고 orca만 가짜다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { classify } from "../src/policy/classify.ts";
import type { Mine } from "../src/policy/classify.ts";
import { WorkerRig, git, mail } from "../testkit/workers.ts";

const objectsOf = (gitDir: string): string[] => readdirSync(join(gitDir, "objects")).filter((d) => /^[0-9a-f]{2}$/.test(d)).flatMap((d) => readdirSync(join(gitDir, "objects", d)).map((f) => join(gitDir, "objects", d, f)));
const realpath = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};
const works = (dir: string): void => {
  git(dir, "status", "--porcelain");
  git(dir, "fsck", "--no-dangling");
};

/** 일을 끝냈다고 보고하게 하고 알린 글을 돌려준다. */
async function finish(x: WorkerRig): Promise<string> {
  x.gets(mail("worker_done", "끝"));
  return x.told("끝냈다고");
}

/** 폴더 d를 다른 곳을 가리키는 링크로 바꾸고 되돌리기를 쉬지 않고 되풀이한다. 살아 있는 워커의 프로세스가 할 수 있는 일이다. */
function swapper(t: TestContext, dir: string, names: string[], to: string): () => Promise<void> {
  const code = `const f=require("fs"),p=require("path");const [dir,to,...n]=process.argv.slice(1);
    for(;;)for(const d of n){const a=p.join(dir,d),b=a+".bak";try{f.renameSync(a,b)}catch{try{f.mkdirSync(b)}catch{}}try{f.symlinkSync(to,a)}catch{}
    for(let i=0;i<2e4;i++);try{f.unlinkSync(a)}catch{}try{f.renameSync(b,a)}catch{}}`;
  const child = spawn(process.execPath, ["-e", code, dir, to, ...names], { stdio: "ignore" });
  t.after(() => child.kill());
  return async () => {
    child.kill();
    await new Promise((r) => (child.signalCode !== null ? r(null) : child.once("exit", r)));
  };
}

describe("되돌리기의 경합", { concurrency: 2 }, () => {
  for (const [name, inRepo] of [["작업 폴더 밖", false], ["저장소의 .git/hooks", true]] as const) {
    test(`되돌리는 동안 폴더를 링크로 바꿔도 ${name}에 써지지 않는다`, async (t) => {
      const x = new WorkerRig(t);
      const dirs = Array.from({ length: 10 }, (_, i) => `d${i}`);
      for (const d of dirs) {
        mkdirSync(join(x.repo, d));
        for (let i = 0; i < 20; i++) writeFileSync(join(x.repo, d, `${d}-${i}`), `${d} ${i}\n`);
      }
      await x.start();
      const target = inRepo ? join(x.repo, ".git/hooks") : join(x.root, "밖");
      mkdirSync(target, { recursive: true });
      const [hooks, clean] = [readdirSync(target).length, (): void => dirs.forEach((d) => [d, `${d}.bak`].forEach((n) => rmSync(join(x.repo, n), { recursive: true, force: true })))];
      clean();
      await finish(x);
      const { lost } = x.worker();
      assert.equal(lost[0]!.what.files.length, 200);
      const again = (): void => {
        for (const f of lost[0]!.what.files) for (const n of [f, f.replace("/", ".bak/")]) if (realpath(join(x.repo, n)) === join(x.repo, n)) rmSync(join(x.repo, n), { force: true });
      };
      const stop = swapper(t, x.repo, dirs, target);
      for (let i = 0; i < 12; i++) {
        x.worker().lost = structuredClone(lost);
        await x.workers.restore(x.worker());
        // 다음 번에도 되돌릴 것이 있게, 제자리에 돌아온 것을 지운다. 링크로 바뀐 순간에 밖의 것을 지우지 않도록 이름을 하나씩 본다.
        again();
      }
      const leaked = readdirSync(target).length - hooks;
      // 대조: 같은 프로세스를 샌드박스 없이 돌리면 샌다. 경합이 정말 일어난다는 확인이다.
      const [helper, job] = [join(lost[0]!.snap.copy, "../put-back.mts"), join(x.root, "job.json")];
      writeFileSync(job, JSON.stringify(lost[0]!.what.files.map((f) => ({ how: "new", from: join(lost[0]!.snap.copy, f), to: join(x.repo, f) }))));
      let control = 0;
      for (let i = 0; i < 40 && control === 0; i++) {
        again();
        execFileSync(process.execPath, [helper, job]);
        control = readdirSync(target).length - hooks;
      }
      await stop();
      t.diagnostic(`${name}: 12번 되돌리는 동안 새어 나간 파일 ${leaked}개, 샌드박스 없는 대조 ${control}개`);
      assert.equal(leaked, 0);
      assert.ok(control > 0, "대조에서 경합이 일어나지 않아 시험이 헛돌았다");
      clean();
      x.worker().lost = structuredClone(lost);
      assert.match((await x.workers.restore(x.worker())).text, /200개를 모두/, "경합이 없으면 모두 돌아온다");
    });
  }

  test("되돌리는 프로세스와 git은 데몬이 만든 샌드박스 규칙 없이는 실행되지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const own: Mine = { desk: null, terminals: new Set(), dispatches: new Set(), questions: new Set(), commands: new Set(), store: "/s", gitDirs: new Set(["/r/.git"]) };
    const node = ["/s/a/put-back.mts", "/s/a/job.json"];
    assert.partialDeepStrictEqual(classify("node", node, own), { do: "run", class: "change", confined: true });
    for (const within of [undefined, "/tmp/x.sb", "/s/../tmp/x.sb"]) assert.partialDeepStrictEqual(await x.runner.run("node", node, "change", { own, within }), { ok: false, detail: "unconfined" });
    for (const a of [["/s/a/other.mts", "/s/a/job.json"], ["/x/put-back.mts", "/s/a/job.json"], ["/s/a/put-back.mts", "/x/job.json"], [...node, "x"]]) assert.notEqual(classify("node", a, own).do, "run", a.join(" "));
    for (const a of [["/r", "-delete"], ["/r", "(", "-iname", ".git", "-o", "-type", "f", "-links", "+1", ")", "-print0", "-delete"]]) assert.notEqual(classify("find", a, own).do, "run", a.join(" "));
  });
});

describe("git 기록의 손상", { concurrency: 4 }, () => {
  test("원본에서 일하며 HEAD, 인덱스, 객체, 브랜치 파일을 망가뜨리면 알리고 되돌린다", async (t) => {
    const x = new WorkerRig(t);
    const at = join(x.repo, ".git");
    writeFileSync(join(x.repo, "새 파일.txt"), "add만 해 둔 것\n");
    git(x.repo, "add", ".");
    const staged = git(x.repo, "ls-files", "-s");
    await x.start();
    const all = objectsOf(at);
    writeFileSync(join(at, "HEAD"), "쓰레기\n");
    writeFileSync(join(at, "index"), "쓰레기");
    writeFileSync(join(at, "refs/heads/other"), "쓰레기\n");
    for (const f of all.slice(0, 3)) unlinkSync(f);
    chmodSync(all[4]!, 0o644);
    writeFileSync(all[4]!, "쓰레기");
    assert.throws(() => git(x.repo, "status"));
    const told = await finish(x);
    assert.match(told, /git 기록이 사라지거나 망가진 저장소 repo: .*HEAD.*인덱스.*객체 4개/);
    const back = await x.workers.restore(x.worker());
    assert.match(back.text, /모두 사본에서 되돌렸다. 인덱스/);
    works(x.repo);
    assert.equal(git(x.repo, "ls-files", "-s"), staged);
    assert.equal(git(x.repo, "symbolic-ref", "HEAD"), "refs/heads/main");
    assert.equal(git(x.repo, "rev-parse", "other"), git(x.repo, "rev-parse", "main"));
  });

  test("새 작업 공간에서 원본의 HEAD, 인덱스, 객체를 망가뜨려도 알리고, 원본에 add만 해 둔 내용까지 되돌린다", async (t) => {
    const x = new WorkerRig(t);
    const wt = join(x.root, "wt");
    git(x.repo, "worktree", "add", "-q", "-b", "feat", wt);
    writeFileSync(join(x.repo, "귀한 것.txt"), "add만 해 둔 것\n");
    git(x.repo, "add", ".");
    const blob = git(x.repo, "rev-parse", ":귀한 것.txt");
    unlinkSync(join(x.repo, "귀한 것.txt"));
    await x.start({ place: { ...x.place, id: `repo-1::${wt}`, path: wt } });
    writeFileSync(join(x.repo, ".git/HEAD"), "ref: refs/heads/other\n");
    unlinkSync(join(x.repo, ".git/index"));
    for (const f of objectsOf(join(x.repo, ".git"))) unlinkSync(f);
    assert.match(await finish(x), /저장소 wt: .*객체 \d+개/);
    assert.ok((await x.workers.restore(x.worker())).ok);
    works(x.repo);
    works(wt);
    assert.equal(git(x.repo, "symbolic-ref", "HEAD"), "refs/heads/main");
    assert.equal(git(x.repo, "cat-file", "-p", blob), "add만 해 둔 것");
    assert.equal(git(x.repo, "rev-parse", ":귀한 것.txt"), blob);
  });

  test("하위 저장소의 .git을 지우거나 망가뜨리거나 브랜치를 지우면 알리고 되돌린다. git이 아닌 폴더에서도 같다", async (t) => {
    const x = new WorkerRig(t);
    const plain = join(x.root, "여러 저장소");
    mkdirSync(plain);
    x.world.spaces!.push({ name: "여럿", path: plain });
    x.gets();
    const commits: Record<string, string> = {};
    for (const name of ["가", "나", "다"]) {
      const at = join(plain, name);
      mkdirSync(at);
      git(at, "init", "-q", "-b", "main");
      writeFileSync(join(at, "f"), name);
      git(at, "add", ".");
      git(at, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", name);
      git(at, "branch", "keep");
      commits[name] = git(at, "rev-parse", "HEAD");
    }
    await x.start({ place: { ...x.place, id: `repo-1::${plain}`, path: plain } });
    rmSync(join(plain, "가/.git"), { recursive: true });
    unlinkSync(join(plain, "나/.git/HEAD"));
    git(join(plain, "다"), "branch", "-D", "keep");
    const told = await finish(x);
    for (const s of [/저장소 가: \.git 폴더 전체/, /저장소 나: .*HEAD/, /저장소 다: 브랜치 keep/]) assert.match(told, s);
    const back = await x.workers.restore(x.worker());
    assert.match(back.text, /모두 사본에서/, back.text);
    for (const name of ["가", "나", "다"]) {
      works(join(plain, name));
      assert.equal(git(join(plain, name), "rev-parse", "keep"), commits[name]);
    }
  });

  test("커밋, 브랜치 전환, gc, 사용자가 옆에서 한 전환은 손상으로 세지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const wt = join(x.root, "wt");
    git(x.repo, "worktree", "add", "-q", "-b", "feat", wt);
    const go = (at: string, ...a: string[]): string => git(at, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a);
    await x.start({ place: { ...x.place, id: `repo-1::${wt}`, path: wt } });
    writeFileSync(join(wt, "a.txt"), "고침\n");
    go(wt, "commit", "-qam", "고침");
    go(wt, "switch", "-qc", "topic");
    go(wt, "commit", "-q", "--amend", "-m", "다시");
    git(x.repo, "gc", "-q", "--prune=now");
    let told = await finish(x);
    assert.doesNotMatch(told, /사라지거나|확인하지 못했다|짧게 알린다/);
    const y = new WorkerRig(t);
    git(y.repo, "worktree", "add", "-q", "-b", "feat", join(y.root, "wt"));
    await y.start({ place: { ...y.place, id: `repo-1::${join(y.root, "wt")}`, path: join(y.root, "wt") } });
    git(y.repo, "switch", "-q", "other");
    told = await finish(y);
    assert.doesNotMatch(told, /사라지거나/);
    assert.match(told, /현재 브랜치가 main에서 other로 바뀌었다/);
  });

  test("사본까지 망가져 되돌릴 수 없으면 되돌렸다고 하지 않는다", async (t) => {
    const x = new WorkerRig(t);
    await x.start();
    writeFileSync(join(x.repo, ".git/HEAD"), "쓰레기\n");
    await finish(x);
    writeFileSync(join(x.worker().snap.copy, ".git/HEAD"), "사본도 쓰레기\n");
    const r = await x.workers.restore(x.worker());
    assert.equal(r.ok, false);
    assert.match(r.text, /1개는 되돌리지 못했다.*HEAD/s);
  });
});

describe("띄우기 전후에 살피기", { concurrency: 4 }, () => {
  test("밖의 파일과 하드링크로 이어진 폴더, 폴더 전체를 훅으로 쓰는 저장소에서는 이유를 말하고 띄우지 않는다", async (t) => {
    const x = new WorkerRig(t);
    writeFileSync(join(x.root, "밖.txt"), "precious\n");
    linkSync(join(x.root, "밖.txt"), join(x.repo, "이어진 것.txt"));
    assert.match((await x.start()).text, /하드링크로 이어져 있어.*이어진 것\.txt/);
    unlinkSync(join(x.repo, "이어진 것.txt"));
    linkSync(join(x.repo, "a.txt"), join(x.repo, "src/a2.txt")); // 안에서만 이어진 것은 괜찮다.
    git(x.repo, "config", "core.hooksPath", ".");
    assert.match((await x.start()).text, /작업 폴더 전체나/);
    assert.ok(!x.ran("terminal create").some((l) => l.includes("run.sh")));
    git(x.repo, "config", "core.hooksPath", "tools/hooks");
    git(x.repo, "config", "filter.x.clean", "node src/b.txt --flag");
    mkdirSync(join(x.repo, "tools/hooks"), { recursive: true });
    assert.ok((await x.start()).ok);
    const shut = (JSON.parse(readFileSync(x.worker().settings, "utf8")) as { sandbox: { filesystem: { denyWrite: string[] } } }).sandbox.filesystem.denyWrite;
    for (const f of ["tools/hooks", "src/b.txt"]) assert.ok(shut.includes(join(x.repo, f)), f);
  });

  test("이 맥에서 복제해 객체를 나눠 쓰는 저장소에서는 띄우지 않고 푸는 방법을 말한다", async (t) => {
    const x = new WorkerRig(t);
    const copy = join(x.root, "복제");
    git(x.root, "clone", "-q", x.repo, copy);
    const r = await x.start({ place: { ...x.place, path: copy } });
    assert.match(r.text, /git repack -a -d/);
    git(copy, "repack", "-q", "-a", "-d");
    assert.ok((await x.start({ place: { ...x.place, path: copy } })).ok);
  });

  test("하위 폴더의 도구 설정, 밖을 가리키는 링크, 남은 rebase를 알리고, 파이프로 바꿔 둔 파일에 매달리지 않는다", async (t) => {
    const x = new WorkerRig(t);
    writeFileSync(join(x.repo, "큰 것.txt"), "12345\n");
    await x.start();
    mkdirSync(join(x.repo, "src/.claude"));
    writeFileSync(join(x.repo, "src/.claude/settings.json"), "{}");
    symlinkSync(join(process.env.HOME!, "없는-파일-ov"), join(x.repo, "메모.md"));
    mkdirSync(join(x.repo, ".git/rebase-merge"));
    unlinkSync(join(x.repo, "큰 것.txt"));
    execFileSync("/usr/bin/mkfifo", [join(x.repo, "src/.mcp.json")]);
    execFileSync("/usr/bin/mkfifo", [join(x.repo, "큰 것.txt")]);
    const told = await finish(x);
    for (const s of ["src/.claude/settings.json", "메모.md", "rebase --continue", "사라진 파일 1개: 큰 것.txt"]) assert.ok(told.includes(s), `${s}\n${told}`);
  });

  test("보호 장치의 자기 점검이 실패하면 띄우지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const real = x.runner.run.bind(x.runner);
    for (const answer of [{ ok: true, code: 0, stdout: "bad\n", stderr: "" }, { ok: true, code: 1, stdout: "", stderr: "x" }, { ok: false, reason: "timeout", detail: "" }] as const) {
      x.runner.run = (async (program, args, ...rest) => (program === "node" && args[1] === "--self-test" ? answer : real(program, args, ...rest))) as typeof x.runner.run;
      const r = await x.start();
      assert.equal(r.ok, false);
      assert.match(r.text, /보호 장치가 제대로 돌지 않아/);
    }
    assert.ok(!x.ran("terminal create").some((l) => l.includes("run.sh")));
    x.runner.run = real;
    assert.ok((await x.start()).ok);
  });
});
