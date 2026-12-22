// 실제 Haiku에 스몰톡을 부탁해, 데우기 전과 뒤의 시간과 거르기를 지난 비율을 잰다. 소리는 내지 않는다.
//   node testkit/haiku-real.ts     (실제 호출 9회)
// 첫 말에 쓰려면: 뗀 뒤 Apple의 글(약 0.3초)에 부탁해, Whisper의 글(약 1.3초)과 하한(2.2초)을 더한 3.5초 안에 소리까지 있어야 한다.
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config.ts";
import { isWorry } from "../src/filler/cue.ts";
import { Haiku, checkTalk, field } from "../src/filler/haiku.ts";
import { newDir } from "./stt/tools.ts";

const { model, effort } = DEFAULTS.filler;
const open = (): Haiku => new Haiku({ claude: join(homedir(), ".local/bin/claude"), model, effort, dataDir: newDir("haiku"), env: process.env, log: (l) => console.error(l), timeoutMs: 15_000 });
const talk = async (h: Haiku, user: string, now = "사용자의 말을 읽고 생각하기"): Promise<number> => {
  const at = performance.now();
  const raw = await h.ask({ ask: "talk", user, done: [], now, said: [] });
  const ms = Math.round(performance.now() - at);
  const text = checkTalk(field(raw, "say"), [], user, isWorry(user));
  console.log(`${String(ms).padStart(5)}ms ${text === null ? "버림" : "씀  "} [${user}] ${raw}`);
  if (text !== null) used++;
  return ms;
};
let used = 0;

const cold = open();
cold.start();
console.log("데우지 않은 첫 물음");
const first = await talk(cold, "레디스랑 카프카 차이를 설명해 줘");
cold.dispose();

const h = open();
h.warm(); // 데몬이 준비될 때 하는 것과 같다.
await new Promise((r) => setTimeout(r, 8_000));
console.log("데운 뒤");
const times: number[] = [];
for (const u of [
  "로그인 버그가 왜 생기는지 찾아 줘", "포스트그레스랑 마이에스큐엘을 비교해 줘", "어제 배포한 뒤로 응답이 느려진 것 같은데 확인해 줘",
  "결제 모듈을 따로 떼어 낼까 고민이야", "로그인 화면을 리액트로 다시 만들면 어떨까",
  "설정 파일에 세션 시간이 얼마로 돼 있어",
]) times.push(await talk(h, u));
times.push(await talk(h, "워커들 상태를 알려 줘", "워커와 작업 공간의 상태 보기"));
h.dispose();
const s = times.toSorted((a, b) => a - b);
console.log(`첫 물음 ${first}ms, 데운 뒤 중앙값 ${s[s.length >> 1]}ms, 최대 ${s.at(-1)}ms, 쓴 말 ${used}/${times.length + 1}`);
process.exit(0);
