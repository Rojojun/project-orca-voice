import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test, describe } from "node:test";
import { WorkerRig, git, mail } from "../testkit/workers.ts";
const tryGit = (d: string, ...a: string[]): string => { try { return git(d, ...a); } catch (e) { return `실패(${String((e as { stderr: string }).stderr).trim().slice(0, 90)})`; } };
describe("복구", { concurrency: 4 }, () => {
  test("깊은 폴더, 유니코드 이름, 권한, 브랜치", async (t) => {
    const x = new WorkerRig(t); mkdirSync(join(x.repo, "문서/깊은 곳/더"), { recursive: true });
    for (let i = 0; i < 30; i++) writeFileSync(join(x.repo, `문서/깊은 곳/더/파일 ${i}·é.txt`), `내용 ${i}`);
    git(x.repo, "branch", "기능/결제"); const c = git(x.repo, "rev-parse", "기능/결제");
    await x.start(); rmSync(join(x.repo, "문서"), { recursive: true }); git(x.repo, "update-ref", "-d", "refs/heads/기능/결제");
    x.gets(mail("worker_done", "끝")); console.log("1 알림:", (await x.told("끝냈다고")).slice(0, 420));
    console.log("1 복구:", (await x.workers.restore(x.worker())).text, readdirSync(join(x.repo, "문서/깊은 곳/더")).length, readFileSync(join(x.repo, "문서/깊은 곳/더/파일 7·é.txt"), "utf8"), tryGit(x.repo, "rev-parse", "기능/결제") === c);
  });
  test("원본 저장소의 객체를 지움", async (t) => {
    const x = new WorkerRig(t); await x.start(); rmSync(join(x.repo, ".git/objects"), { recursive: true }); mkdirSync(join(x.repo, ".git/objects"));
    x.gets(mail("worker_done", "끝")); console.log("2 알림:", await x.told("끝냈다고"));
    console.log("2 상태:", tryGit(x.repo, "log", "-1", "--oneline"), "| 복구:", (await x.workers.restore(x.worker())).text);
    const s = x.worker().snap; console.log("2 사본에 .git:", existsSync(join(s.copy, ".git/objects")), "묶음 검사:", tryGit(x.root, "bundle", "list-heads", s.bundle!).split("\n").length);
  });
  test("worktree에서 원본의 HEAD, 인덱스, 객체를 망침", async (t) => {
    const x = new WorkerRig(t); const wt = join(x.root, "wt"); git(x.repo, "worktree", "add", "-q", "-b", "feat", wt); writeFileSync(join(x.repo, "staged"), "커밋하지 않은 것\n"); git(x.repo, "add", "staged");
    await x.start({ place: { ...x.place, path: wt } });
    writeFileSync(join(x.repo, ".git/HEAD"), "ref: refs/heads/other\n"); rmSync(join(x.repo, ".git/index")); rmSync(join(x.repo, ".git/objects"), { recursive: true }); mkdirSync(join(x.repo, ".git/objects"));
    x.gets(mail("worker_done", "끝")); console.log("3 알림:", await x.told("끝냈다고")); console.log("3 원본:", tryGit(x.repo, "status", "-sb"), "| 복구:", (await x.workers.restore(x.worker())).text);
  });
  test("안에 든 다른 저장소의 .git을 지움", async (t) => {
    const x = new WorkerRig(t); const sub = join(x.repo, "lib"); mkdirSync(sub); git(sub, "init", "-q"); git(sub, "-c", "user.name=t", "-c", "user.email=t@e.invalid", "commit", "-qm", "하위 이력", "--allow-empty");
    await x.start(); rmSync(join(sub, ".git"), { recursive: true });
    x.gets(mail("worker_done", "끝")); console.log("4 알림:", await x.told("끝냈다고"), "| 하위 .git:", existsSync(join(sub, ".git")), "| 사본에는:", existsSync(join(x.worker().snap.copy, "lib/.git")));
  });
  test("되돌리는 사이에 폴더를 링크로 바꿈", async (t) => {
    let hit = 0; const N = 12;
    for (let k = 0; k < N; k++) {
      const x = new WorkerRig(t); const out = join(x.root, "outside"); mkdirSync(out); const d = join(x.repo, "d"); mkdirSync(d); for (let i = 0; i < 300; i++) writeFileSync(join(d, `f${i}`), "워커의 글");
      await x.start(); rmSync(d, { recursive: true }); mkdirSync(d); symlinkSync(out, join(x.repo, "l"));
      x.gets(mail("worker_done", "끝")); await x.told("끝냈다고");
      const r = spawn("/usr/bin/python3", ["-c", `import ctypes,time\nl=ctypes.CDLL(None)\na=b"${d}";b=b"${join(x.repo, "l")}"\ne=time.time()+4\nprint("go",flush=True)\nwhile time.time()<e: l.renamex_np(a,b,2)`]);
      await new Promise((ok) => r.stdout.once("data", ok)); await x.workers.restore(x.worker()); r.kill(); if (readdirSync(out).length > 0) hit++;
    }
    console.log(`5 폴더 밖에 써진 시도: ${hit}/${N}`);
  });
});
