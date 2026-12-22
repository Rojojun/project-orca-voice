// 실제 Claude와 실제 시스템 프롬프트에 글을 넣고 답과 쓴 도구를 본다. 인식이 틀린 글을 어떻게 이해하는지 확인할 때 쓴다.
//   node testkit/ask-real.ts <목록.tsv>      한 줄에 하나: 말하려던 것<탭>인식된 글<탭>다른 인식기의 글(없어도 됨)
// Orca는 가짜이고 워커 둘(로그인 버그, 결제 오류)이 떠 있다. 문장마다 새 대화로 묻는다. 한 번에 네 개씩 돌린다.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { systemPrompt, userMessage } from "../src/brain/prompt.ts";
import { Brain } from "../src/brain/session.ts";
import { DEFAULTS } from "../src/config.ts";
import { Runner } from "../src/policy/run.ts";
import { DAEMON_TOOLS, SERVER, Tools } from "../src/tools/index.ts";
import { fakeSpeech, noWorkers } from "./workers.ts";
import { FAKE_ORCA, FakeOrca, replies } from "./orca.ts";

const cases = readFileSync(process.argv[2]!, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => l.split("\t"));
const root = mkdtempSync(join(tmpdir(), "orca-voice-ask-"));

async function ask(text: string, alt: string | undefined, dir: string): Promise<string> {
  mkdirSync(dir);
  let answer = "";
  const { promise, resolve: finish } = Promise.withResolvers<void>();
  const orca = new FakeOrca(dir, replies({ agents: [{ task: "로그인 버그" }, { task: "결제 오류" }] }));
  const runner = new Runner({ bins: { ...DEFAULTS.bins, orca: FAKE_ORCA }, cwd: dir, env: { ...process.env, ...orca.env }, log: () => {} });
  const tools = new Tools({ runner, workers: noWorkers(runner, dir), speech: fakeSpeech(), home: homedir(), log: () => {}, turn: () => "t1", onOpened: () => {}, onCall: () => {} });
  const brain = new Brain({
    daemonTools: { names: DAEMON_TOOLS, servers: () => ({ [SERVER]: tools.server() }) },
    claude: join(homedir(), ".local/bin/claude"),
    ...DEFAULTS.brain,
    systemPrompt: systemPrompt(homedir(), resolve(import.meta.dirname, "../..")),
    dataDir: dir,
    env: process.env,
    log: () => {},
    on: {
      text: (_, delta) => void (answer += delta),
      blockEnd: () => {},
      tool: (_, name) => void (answer += ` <${name}> `),
      done: () => finish(),
      failed: (_, why) => {
        answer += `(실패: ${why})`;
        finish();
      },
      session: () => {},
      dead: () => finish(),
    },
  });
  await brain.start();
  brain.send("t1", userMessage({ text, ...(alt ? { alt } : {}) }));
  await promise;
  brain.dispose();
  return answer.replace(/\s+/g, " ").trim();
}

const out: string[] = [];
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let i = next++; i < cases.length; i = next++) {
    const [said, text, alt] = cases[i]!;
    out[i] = `${i + 1}. 말한 것: ${said}\n   인식: ${text}${alt ? `  / 다른 인식기: ${alt}` : ""}\n   답: ${await ask(text!, alt, join(root, String(i)))}`;
  }
}));
console.log(out.join("\n"));
process.exit(0);
