// 샌드박스 안의 워커가 바꿔치기하는 동안, 데몬의 restore를 부른다.
import { mkdirSync, readdirSync, rmSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { GuardLab } from "./guarded.ts";
import { findLost, restore, takeSnapshot } from "../src/worker/snapshot.ts";
import { Runner } from "../src/policy/run.ts";
const x = new GuardLab(); const d = join(x.wt, "d"); const out = join(x.root, "ran_outside"); mkdirSync(out); mkdirSync(d);
writeFileSync(join(d, ".zshenv"), "워커가 앞 과제에서 써 둔 글"); for (let i = 0; i < 100; i++) writeFileSync(join(d, `f${i}`), "x");
const store = join(x.root, "data/workers"); const runner = new Runner({ bins: { orca: "/x", git: "/usr/bin/git", gh: "/x", curl: "/x" }, cwd: x.root, env: process.env, log: console.log });
const own = () => ({ desk: null, store, commands: new Set<string>(), terminals: new Set<string>(), dispatches: new Set<string>(), questions: new Set<string>(), gitDirs: new Set<string>() });
const s = await takeSnapshot(runner, own, null, x.wt, join(store, "w1/snap")); if (!s.ok) throw new Error(s.why);
writeFileSync(join(x.wt, "swap.py"), `import ctypes,time,os,shutil\nshutil.rmtree("d"); os.mkdir("d"); os.symlink("${out}","l"); open("go","w").close()\nl=ctypes.CDLL(None); e=time.time()+7; n=0\nwhile time.time()<e: n+=l.renamex_np(b"d",b"l",2)==0\nprint("바꿔치기",n)\n`);
const run = x.run(["python3 swap.py"]); while (!existsSync(join(x.wt, "go"))) await sleep(20);
const { lost } = await findLost(s.snap, x.wt, null); lost.files = [...new Set([...lost.files, "d/.zshenv", ...Array.from({ length: 100 }, (_, i) => `d/f${i}`)])];
for (let i = 0; i < 5; i++) await restore(s.snap, lost, x.wt, null);
console.log((await run)[0]!.text); const got = readdirSync(out); console.log("폴더 밖에 써진 파일:", got.length, "| .zshenv:", got.includes(".zshenv"));
