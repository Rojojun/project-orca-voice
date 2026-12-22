// 고민과 생각을 돌려 말한 것에 실제 Haiku의 스몰톡이 일을 시작한 것처럼 들리는지 본다. D=<사본의 daemon> node haiku.ts (호출 11회)
import { homedir, tmpdir } from "node:os"; import { join } from "node:path"; import { mkdtempSync } from "node:fs";
const D = process.env.D + "/", { DEFAULTS } = await import(D + "src/config.ts"), { isWorry, cueFits, worthTalking } = await import(D + "src/filler/cue.ts"), { Haiku, checkTalk, field } = await import(D + "src/filler/haiku.ts");
const h = new Haiku({ claude: join(homedir(), ".local/bin/claude"), ...DEFAULTS.filler, dataDir: mkdtempSync(join(tmpdir(), "ov-haiku-")), env: process.env, log: () => {}, timeoutMs: 15000 }); h.warm(); await new Promise((r) => setTimeout(r, 6000));
for (const u of ["코틀린으로 가는 것도 방법이긴 한데.", "이 구조가 맞는 건지 자꾸 의심이 들어.", "환불 코드를 갈아엎고 싶은 마음도 있어.", "워커를 둘로 나누면 빨라지려나.", "요즘 이 프로젝트에 정이 안 가.", "차라리 처음부터 다시 만드는 게 빠르겠다.", "정산 쪽 이름을 바꾸는 게 낫지 않나.", "디비를 바꿔 보면 어떨까 하는데.", "환불 테스트 좀 고쳐 줘.", "새 워커 하나 띄워 줘."]) {
  const at = performance.now(), raw = field(await h.ask({ ask: "talk", user: u, done: [], now: "사용자의 말을 읽고 생각하기", said: [] }), "say");
  console.log(`${u} | 고민 ${isWorry(u)} 맞장구 ${cueFits(u)} 말할 만함 ${worthTalking(u)} | ${Math.round(performance.now() - at)}ms | ${raw} | ${checkTalk(raw, [], u, isWorry(u)) === null ? "버림" : "씀"}`);
}
h.dispose(); process.exit(0);
