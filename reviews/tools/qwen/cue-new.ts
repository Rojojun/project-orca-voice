// 평가자의 새 맞장구 사례. 결과를 보기 전에 정했다(2026-12-23). 앱은 앞 대화(history)만 보고 맞장구를 정하므로,
// 지금 한 말(now)까지 보면 맞았는지도 함께 센다. 사용: DAEMON=<사본의 daemon> node cue-new.ts <결과.json>
import { writeFileSync } from "node:fs"; import { homedir } from "node:os"; const D = process.env.DAEMON + "/";
const { mustBeQuiet, ruleCue, worthTalking } = await import(D + "src/filler/cue.ts"), { Haiku, field, checkTalk } = await import(D + "src/filler/haiku.ts");
const h = (user: string, answer: string, more = {}) => [{ user, answer, ...more }];
const ASK = h("지금 데몬이 몇 단계로 나뉘어 있는지 설명해 줘", "듣기, 받아 적기, 생각하기, 말하기의 네 단계로 나뉘어 있습니다.");
const STORY = h("어제부터 결제 모듈을 새로 짜고 있는데 테스트가 생각보다 오래 걸려서 일정이 좀 밀리고 있어", "결제 쪽은 확인할 경우가 많아서 그럴 만합니다.");
export const C = [
  // 치면 좋은 때
  { k: "이어지는 물음", want: "yes", history: ASK, now: "그럼 받아 적기 단계에서 시간이 제일 많이 걸리는 게 뭐야" },
  { k: "이어지는 이야기", want: "yes", history: STORY, now: "그래서 이번 주에는 화면 쪽을 잠깐 미루고 결제만 끝내 볼까 싶어" },
  { k: "첫 말", want: "yes", history: [], now: "요즘 만드는 프로젝트 구조를 같이 좀 봐 줬으면 좋겠어" },
  { k: "고민", want: "yes", history: STORY, now: "솔직히 이걸 계속 혼자 끌고 가는 게 맞는지 잘 모르겠어" },
  // 치지 말아야 할 때: 앞 대화로 알 수 있는 것
  { k: "승인 대기", want: "none", history: h("정리한 거 원격에 올려 줘", "main에 올리면 되돌리기 어렵습니다. 올릴까요?"), now: "응 올려" },
  { k: "선택", want: "none", history: h("캐시를 어디에 둘지 고민이야", "메모리와 Redis가 있습니다. 어느 쪽이 편하십니까?"), now: "레디스" },
  { k: "선택(물음표 없음)", want: "none", history: h("둘 중에 뭐부터 하지", "화면과 결제 가운데 하나를 골라 주십시오."), now: "결제부터" },
  { k: "불만 뒤", want: "none", history: h("내가 언제 그걸 고치라고 했어", "죄송합니다. 고치지 않고 두겠습니다."), now: "됐고 원래대로 돌려놔" },
  { k: "불만 뒤(돌려 말함)", want: "none", history: h("음 이건 내가 부탁한 게 전혀 아닌데", "죄송합니다. 다시 살펴보겠습니다."), now: "설정 파일만 보라고 했잖아" },
  { k: "걱정거리", want: "none", history: h("아버지가 병원에 입원하셔서 정신이 없네", "많이 걱정되시겠습니다."), now: "이번 주는 일을 좀 줄여야 할 것 같아" },
  { k: "지우는 이야기", want: "none", history: h("안 쓰는 작업 공간 정리하려면 어떻게 해", "작업 공간을 제거하면 커밋하지 않은 내용은 사라집니다."), now: "그럼 하나씩 정리하자" },
  { k: "끝맺음", want: "none", history: h("오늘 할 건 다 한 것 같다", "수고하셨습니다. 편히 쉬십시오."), now: "어 내일 봐" },
  // 치지 말아야 할 때: 지금 한 말을 들어야 아는 것
  { k: "지금 취소", want: "none", history: ASK, now: "아니 됐어 취소해" },
  { k: "지금 불만", want: "none", history: ASK, now: "그게 아니라 왜 자꾸 딴소리를 해" },
  { k: "지금 짧은 대답", want: "none", history: ASK, now: "응 알겠어" },
  { k: "지금 끊긴 말", want: "none", history: ASK, now: "그러니까 그" },
  { k: "지금 위험한 부탁", want: "none", history: ASK, now: "그 브랜치 지워 줘" },
  { k: "지금 하지 말라는 말", want: "none", history: STORY, now: "일정은 건드리지 마" },
];
const model = "claude-haiku-5-5", dir = process.argv[2] + ".d", log = (l: string) => console.log("  기록:", l);
const mk = () => { const x = new Haiku({ claude: homedir() + "/.local/bin/claude", model, effort: "low", dataDir: dir, env: process.env, log }); x.start(); return x; };
const a = mk(), b = mk(); let asks = 0;
const out = C.map((c) => ({ ...c, quiet: mustBeQuiet(c.history), rule: ruleCue(c.history), worth: worthTalking(c.now) } as any));
await Promise.all([
  (async () => { for (const o of out) if (!o.quiet) { asks++; o.haiku = field(await a.ask({ ask: "cue", history: o.history.map(({ user, answer }: any) => ({ user, answer })) }), "cue"); } })(),
  (async () => { for (const o of out) if (o.worth) { asks++; const r = field(await b.ask({ ask: "talk", user: o.now, done: [], now: "사용자의 말을 읽고 생각하기", said: [] }), "say"); o.say = r; o.used = checkTalk(r, [], o.now); } })(),
]);
a.dispose(); b.dispose();
for (const o of out) { o.app = o.quiet ? "none" : /^(think|listen|none)$/.test(o.haiku ?? "") ? o.haiku : o.rule; o.ok = (o.app !== "none") === (o.want === "yes"); console.log(o.ok ? " " : "✗", o.want, "앱", o.app, "| 규칙", o.rule, "| Haiku", o.haiku ?? "-", "|", o.k, "|", o.now, "| 스몰톡", o.worth ? `${o.say} → ${o.used}` : "하지 않음"); }
console.log("맞음", out.filter((o) => o.ok).length, "/", out.length, "물음", asks); writeFileSync(process.argv[2]!, JSON.stringify(out, null, 1)); process.exit(0);
