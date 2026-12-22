// 써 볼 앱의 데몬이 쓸 준비물을 검사한다. scripts/start-jackson.sh --check가 부른다. 모델을 올리지 않고 아무것도 띄우지 않는다.
import { accessSync, constants, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "../daemon/src/config.ts";
import { PhraseStore } from "../daemon/src/filler/phrases.ts";
import { QwenEngine } from "../daemon/src/speech/qwen.ts";

const ROOT = resolve(import.meta.dirname, "..");
const problems: string[] = [];
const c = loadConfig({ log: (l) => problems.push(l) });
const can = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const must = (name: string, ok: boolean, where: string, hint: string): void => {
  if (ok) console.log(`있음  ${name}`);
  else problems.push(`${name}이(가) 없습니다: ${where}. ${hint}`);
};
must("Claude", can(c.bins.claude), c.bins.claude, "Claude Code를 설치하고 한 번 로그인하세요.");
must("Node", can(c.bins.node), c.bins.node, "Homebrew의 node를 설치하세요.");
must("받아쓰기 서버", can(c.stt.whisper.server), c.stt.whisper.server, "받은 폴더에서 scripts/install.sh를 실행하세요.");
must("받아쓰기 모델", existsSync(c.stt.whisper.model), c.stt.whisper.model, "받은 폴더에서 scripts/install.sh를 실행하세요.");
must("Agent SDK", existsSync(join(ROOT, "daemon/node_modules/@anthropic-ai/claude-agent-sdk")), "daemon/node_modules", "scripts/make-jackson.sh로 다시 만드세요.");
// 없어도 켜지지만 알아야 하는 것
const warn = (ok: boolean, good: string, bad: string): void => console.log(ok ? `있음  ${good}` : `주의  ${bad}`);
warn(can(c.bins.orca), "Orca", `Orca 명령이 없습니다(${c.bins.orca}). 대화는 되지만 Orca의 일은 하지 못합니다.`);
if (c.tts.engine === "qwen") {
  const model = can(c.qwen.python) && existsSync(c.qwen.model) && existsSync(c.qwen.voices);
  warn(model, `목소리 모델(${c.tts.voice})`, "목소리 모델이 없습니다. 시스템 음성(유나)으로 말합니다.");
  if (model) {
    const key = new QwenEngine({ dir: join(c.dataDir, "tmp"), voices: c.qwen.voices, voice: c.tts.voice }).voiceKey;
    const missing = new PhraseStore([join(ROOT, "vendor/phrases", key), join(c.dataDir, "phrases", key)]).missing();
    warn(missing.length === 0, "저장한 말", `저장한 말 ${missing.length}개가 없습니다. 앱이 쉬는 동안 만듭니다.`);
  }
} else console.log("있음  목소리: 시스템 음성(유나). 목소리 모델은 쓰지 않습니다.");
console.log(`단축키 ${c.hotkey}, 기록 ${c.dataDir}`);
for (const p of problems) console.error(`문제  ${p}`);
process.exit(problems.length > 0 ? 1 : 0);
