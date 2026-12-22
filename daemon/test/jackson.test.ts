// 써 볼 앱을 켜고 되돌리는 스크립트(scripts/start-jackson.sh). HOME을 임시 폴더로, pgrep, open, codesign을 가짜로 바꾼다.
// pgrep은 이 시험이 띄운 프로세스만 알려 주므로, 켜져 있는 사용자의 앱은 보지도 끝내지도 못한다.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { alive } from "../testkit/daemon.ts";
import { newDir } from "../testkit/stt/tools.ts";

const SCRIPT = resolve(import.meta.dirname, "../../scripts/start-jackson.sh");

class Mac {
  home = newDir("jackson");
  base = join(this.home, "Library/Application Support/orca-voice");
  jackson = join(this.base, "dev/jackson");
  opened = join(this.home, "opened.log");
  link = join(this.base, "orca-link.json");
  #pids = join(this.home, "pids");
  #t: TestContext;
  constructor(t: TestContext) {
    this.#t = t;
    const bin = join(this.home, "bin");
    for (const d of [bin, join(this.jackson, "daemon/src"), join(this.jackson, "scripts"), join(this.base, "dev/mvp-trial/scripts")]) mkdirSync(d, { recursive: true });
    const put = (file: string, body: string): void => {
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
    };
    writeFileSync(this.#pids, "");
    put(join(bin, "pgrep"), `cat '${this.#pids}'`);
    put(join(bin, "open"), `echo "$@" >> '${this.opened}'`);
    put(join(bin, "codesign"), "exit 0");
    put(join(this.base, "dev/mvp-trial/scripts/run.sh"), `echo "옛 앱 $@" >> '${this.opened}'`);
    writeFileSync(join(this.jackson, "config.json"), "{}");
    writeFileSync(join(this.jackson, "daemon/src/main.ts"), "");
    writeFileSync(join(this.jackson, "scripts/check-jackson.ts"), "");
    this.#app(this.jackson);
  }
  /** 앱이 있는 자리만 만든다. 이 안의 파일은 실행하지 않는다. .app 안의 서명이 맞지 않는 파일을 실행하면 macOS가 "손상됨" 창을 띄운다. */
  #app(dir: string): string {
    const file = join(dir, "OrcaVoice.app/Contents/MacOS/OrcaVoice");
    mkdirSync(join(dir, "OrcaVoice.app/Contents/MacOS"), { recursive: true });
    writeFileSync(file, "");
    return file;
  }
  /** 켜져 있는 앱. 실행하는 것은 /bin/sleep이고, 스크립트가 ps로 보는 명령의 이름만 앱의 자리다. */
  async running(where: "old" | "jackson"): Promise<number> {
    const file = this.#app(where === "old" ? this.base : this.jackson);
    const child = spawn("/bin/sleep", ["60"], { argv0: file, stdio: "ignore" });
    this.#t.after(() => child.kill("SIGKILL"));
    writeFileSync(this.#pids, `${readFileSync(this.#pids, "utf8")}${child.pid}\n`);
    await sleep(50);
    assert.ok(alive(child.pid!));
    assert.equal(execFileSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(child.pid)], { encoding: "utf8" }).trim(), `${file} 60`);
    return child.pid!;
  }
  /** 답을 주면 터미널에서 실행한 것처럼, 주지 않으면 터미널 없이 실행한다. */
  start(args: string[], answer?: string): Promise<{ code: number; out: string }> {
    const env = { ...process.env, HOME: this.home, PATH: `${join(this.home, "bin")}:/usr/bin:/bin` };
    const [bin, argv] = answer === undefined
      ? [SCRIPT, args]
      : ["/usr/bin/expect", ["-c", `set timeout 25; spawn ${SCRIPT} ${args.join(" ")}; expect "y/N"; send "${answer}\\r"; expect eof; exit [lindex [wait] 3]`]];
    // 기다리는 동안에도 끝난 가짜 앱을 거두어야 하므로 동기로 부르지 않는다.
    return new Promise((done) => {
      execFile(bin, argv, { env, timeout: 30_000 }, (e, stdout, stderr) => done({ code: typeof e?.code === "number" ? e.code : e ? -1 : 0, out: `${stdout}${stderr}` })).stdin?.end();
    });
  }
  get log(): string {
    return existsSync(this.opened) ? readFileSync(this.opened, "utf8") : "";
  }
}

describe("써 볼 앱 켜기", { concurrency: 4 }, () => {
  test("떠 있는 앱이 없으면 자기 설정으로 바로 켠다", async (t) => {
    const m = new Mac(t);
    const r = await m.start([]);
    assert.equal(r.code, 0, r.out);
    assert.equal(m.log, `--env ORCA_VOICE_CONFIG=${m.jackson}/config.json ${m.jackson}/OrcaVoice.app --args --project ${m.jackson}\n`);
  });

  test("옛 앱이 떠 있으면 묻고, 그러라고 할 때만 정상 종료한 뒤 켠다", async (t) => {
    const m = new Mac(t);
    const old = await m.running("old");
    for (const no of ["n", "", "아니"]) {
      const r = await m.start([], no);
      assert.match(r.out, /다른 orca-voice가 켜져 있습니다/);
      assert.match(r.out, /그대로 두었습니다/);
      assert.ok(alive(old) && m.log === "", `"${no}"에 끝냄`);
    }
    const r = await m.start([], "y");
    assert.equal(r.code, 0, r.out);
    assert.ok(!alive(old));
    assert.match(r.out, /--back/);
    assert.match(m.log, /dev\/jackson\/OrcaVoice\.app/);
  });

  test("물어볼 터미널이 없으면 옛 앱을 끝내지도, 새 앱을 켜지도 않는다", async (t) => {
    const m = new Mac(t);
    const old = await m.running("old");
    assert.equal((await m.start([])).code, 1);
    assert.ok(alive(old) && m.log === "");
  });

  test("이미 켜져 있으면 알리기만 하고, --check는 아무것도 띄우지 않는다", async (t) => {
    const m = new Mac(t);
    assert.equal((await m.start(["--check"])).code, 0);
    const pid = await m.running("jackson");
    const r = await m.start([]);
    assert.equal(r.code, 0);
    assert.match(r.out, /이미 켜져 있습니다/);
    assert.ok(alive(pid) && m.log === "");
    assert.equal((await m.start(["--모름"])).code, 2);
  });

  test("--back: 함께 켜기를 끄고, 이 앱만 끝낸 뒤 옛 앱을 켠다", async (t) => {
    const m = new Mac(t);
    const pid = await m.running("jackson");
    writeFileSync(m.link, JSON.stringify({ follow: true, args: ["--project", "/p"], config: "/c.json" }));
    const r = await m.start(["--back"]);
    assert.equal(r.code, 0, r.out);
    assert.ok(!alive(pid));
    assert.deepEqual(JSON.parse(readFileSync(m.link, "utf8")), { follow: false, args: ["--project", "/p"], config: "/c.json" });
    assert.equal(m.log, `옛 앱 --project ${m.base}/dev/mvp-trial\n`);
    const old = new Mac(t);
    const keep = await old.running("old");
    await old.start(["--back"]); // 옛 앱은 이 스크립트가 끝내지 않는다.
    assert.ok(alive(keep));
  });

  test("셸 문법이 맞다", () => {
    for (const f of ["start-jackson.sh", "make-jackson.sh", "build-app.sh"]) execFileSync("/bin/zsh", ["-n", resolve(SCRIPT, "..", f)]);
  });
});
