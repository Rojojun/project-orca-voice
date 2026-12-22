// 설정 파일(설계 2절). 없으면 기본값으로 만들고, 형식이 틀린 키만 기본값을 쓴다.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ttsEngines } from "./speech/player.ts";
import { sttEngines } from "./stt/index.ts";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type Config = {
  hotkey: string;
  maxRecordMs: number;
  tapMs: number;
  bins: { orca: string; claude: string; node: string; git: string; gh: string; curl: string };
  stt: {
    /** stt/index.ts의 등록 목록에 있는 이름 */
    engine: string;
    whisper: { server: string; model: string; idleUnloadMs: number };
    silencePeakRms: number;
    terms: string[];
  };
  /** engine은 speech/player.ts의 등록 목록에 있는 이름 */
  tts: { engine: string; voice: string };
  /** 말하는 빠르기(0.8~1.6). 음높이는 바뀌지 않는다. */
  speechRate: number;
  /** 글이 화면에 더해졌다는 답을 기다리는 시간. 넘기면 띄우지 못했다고 말한다. */
  screenWaitMs: number;
  /** tts.engine이 "qwen"일 때 쓴다. idleUnloadMs만큼 쓰지 않으면 모델을 내린다(D18). */
  qwen: {
    python: string;
    model: string;
    /** 고를 수 있는 목소리의 목록. tts.voice에 그 id를 적는다. */
    voices: string;
    /** 합성 모델을 쓰는 프로그램들이 함께 지키는 잠금(SoT A10). scripts/speak.sh와 같은 것이다. */
    lock: string;
    idleUnloadMs: number;
  };
  brain: { model: string; effort: Effort };
  filler: { enabled: boolean; model: string; effort: Effort };
  worker: { model: string; effort: Effort; allowedDomains: string[] };
  approval: { answerMs: number; graceMs: number; judgeMs: number; execMs: number };
  dataDir: string;
};

const DATA_DIR = "~/Library/Application Support/orca-voice";

/** 파일에 적히는 모양 그대로다. `~`와 `vendor/`는 읽을 때 바꾼다. */
export const DEFAULTS: Config = {
  hotkey: "ctrl+shift+space",
  maxRecordMs: 60_000,
  tapMs: 300,
  bins: {
    orca: "/Applications/Orca.app/Contents/Resources/bin/orca",
    claude: "~/.local/bin/claude",
    node: "/opt/homebrew/bin/node",
    git: "/usr/bin/git",
    gh: "/opt/homebrew/bin/gh",
    curl: "/usr/bin/curl",
  },
  stt: {
    engine: "whisper",
    whisper: {
      server: "vendor/whisper.cpp/build/bin/whisper-server",
      model: "vendor/models/ggml-large-v3-turbo-q5_0.bin",
      idleUnloadMs: 1_800_000,
    },
    silencePeakRms: 0.01,
    terms: [
      "Orca", "worktree", "Claude", "워커", "git rebase", "feature branch", "main", "pull request", "git diff",
      "push", "Kafka consumer group", "HTML", "orchestration inbox", "Redis sorted set", "nginx",
      "git stash", "Opus", "Sonnet", "Haiku", "워커 세 개",
    ],
  },
  tts: { engine: "qwen", voice: "jackson" },
  speechRate: 1.15,
  screenWaitMs: 2_000,
  qwen: {
    python: "~/Library/Application Support/orca-voice/dev/voice-lab/venv/bin/python",
    model: "~/Library/Application Support/orca-voice/dev/voice-lab/models/qwen3-0.6b-base-8bit",
    voices: "~/Library/Application Support/orca-voice/dev/voices/voices.json",
    lock: "~/Library/Application Support/orca-voice/dev/tts.lock",
    idleUnloadMs: 600_000,
  },
  brain: { model: "claude-opus-5-6", effort: "medium" },
  filler: { enabled: true, model: "claude-haiku-5-5", effort: "low" },
  worker: { model: "claude-opus-5-6", effort: "medium", allowedDomains: ["registry.npmjs.org"] },
  approval: { answerMs: 20_000, graceMs: 3_000, judgeMs: 5_000, execMs: 120_000 },
  dataDir: DATA_DIR,
};

type Rule = (v: unknown) => boolean;
const text: Rule = (v) => typeof v === "string" && v.trim() !== "";
const flag: Rule = (v) => typeof v === "boolean";
const texts: Rule = (v) => Array.isArray(v) && v.every(text);
// Node의 타이머는 2^31-1ms를 넘으면 1ms로 바뀐다. 승인 유예가 사라지는 일이 없도록 막는다.
const ms: Rule = (v) => typeof v === "number" && v > 0 && v <= 2 ** 31 - 1;
const ratio: Rule = (v) => typeof v === "number" && v >= 0 && v <= 1;
const oneOf = (...xs: string[]): Rule => (v) => typeof v === "string" && xs.includes(v);
const effort = oneOf("low", "medium", "high", "xhigh", "max");
const path: Rule = (v) =>
  typeof v === "string" && (isAbsolute(v) || v === "~" || v.startsWith("~/") || v.startsWith("vendor/"));

const RULES: Record<string, Rule> = {
  hotkey: text,
  maxRecordMs: ms,
  tapMs: ms,
  "bins.orca": path,
  "bins.claude": path,
  "bins.node": path,
  "bins.git": path,
  "bins.gh": path,
  "bins.curl": path,
  "stt.engine": (v) => typeof v === "string" && Object.hasOwn(sttEngines, v),
  "stt.whisper.server": path,
  "stt.whisper.model": path,
  "stt.whisper.idleUnloadMs": ms,
  "stt.silencePeakRms": ratio,
  "stt.terms": texts,
  "tts.engine": (v) => typeof v === "string" && Object.hasOwn(ttsEngines, v),
  "tts.voice": text,
  speechRate: (v) => typeof v === "number" && v >= 0.8 && v <= 1.6,
  screenWaitMs: ms,
  "qwen.python": path,
  "qwen.model": path,
  "qwen.voices": path,
  "qwen.lock": path,
  "qwen.idleUnloadMs": ms,
  "brain.model": text,
  "brain.effort": effort,
  "filler.enabled": flag,
  "filler.model": text,
  "filler.effort": effort,
  "worker.model": text,
  "worker.effort": effort,
  "worker.allowedDomains": texts,
  "approval.answerMs": ms,
  "approval.graceMs": ms,
  "approval.judgeMs": ms,
  "approval.execMs": ms,
  dataDir: path,
};

export type LoadOptions = {
  env?: Record<string, string | undefined>;
  home?: string;
  projectRoot?: string;
  log?: (line: string) => void;
};

const PROJECT_ROOT = resolve(import.meta.dirname, "../..");

export function configPath(env: Record<string, string | undefined>, home: string): string {
  return env.ORCA_VOICE_CONFIG || join(expandPath(DATA_DIR, home, ""), "config.json");
}

export function loadConfig(options: LoadOptions = {}): Config {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const root = options.projectRoot ?? PROJECT_ROOT;
  const log = options.log ?? ((line: string) => console.error(line)); // 표준 출력은 앱과의 통로다.

  const given = readOrCreate(configPath(env, home), log);
  const merged = merge(DEFAULTS as unknown as Tree, isTree(given.tts) ? { ...given, tts: chosenTts(given.tts) } : given, "", log);
  return expandPaths(merged, "", home, root) as unknown as Config;
}

/** 앞 버전이 새 설정 파일에 적어 두던 값. 사용자가 고른 것이 아니다. */
const OLD_TTS = { engine: "system", voice: "auto" };
const isOldTts = (tts: Tree): boolean => Object.keys(tts).length === 2 && tts.engine === OLD_TTS.engine && tts.voice === OLD_TTS.voice;

/**
 * 설정 파일의 tts를 읽는 규칙. 앞 버전의 기본값이 그대로면 새 기본값(잭슨)으로 보고, 파일은 고치지 않는다.
 * 유나로 듣고 싶으면 {"engine":"system"}이나 {"engine":"system","voice":"Yuna"}라고 적는다.
 */
function chosenTts(tts: Tree): Tree {
  if (isOldTts(tts)) return {};
  return tts.engine !== undefined && tts.engine !== DEFAULTS.tts.engine && tts.voice === undefined ? { ...tts, voice: "auto" } : tts;
}

/** 앱에서 고른 목소리와 빠르기를 설정 파일에 적는다. 사용자가 적은 다른 값은 그대로 둔다. */
export function saveSpeech(file: string, { voice, rate }: { voice?: string; rate?: number }): void {
  const v: unknown = JSON.parse(readFileSync(file, "utf8")); // JSON이 아니면 고치던 파일일 수 있으므로 쓰지 않고 던진다.
  if (!isTree(v)) throw new Error("설정 파일이 객체가 아님");
  // 앞 버전의 기본값에 목소리만 적으면 유나를 고른 것이 된다.
  if (voice !== undefined) v.tts = { ...(!isTree(v.tts) ? {} : isOldTts(v.tts) ? { engine: DEFAULTS.tts.engine } : v.tts), voice };
  if (rate !== undefined) v.speechRate = rate;
  const next = `${file}.${process.pid}.new`;
  writeFileSync(next, JSON.stringify(v, null, 2) + "\n", { mode: statSync(file).mode });
  renameSync(next, file);
}

type Tree = { [key: string]: unknown };
const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null && !Array.isArray(v);

function readOrCreate(file: string, log: (line: string) => void): Tree {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      log(`설정 파일을 읽지 못해 기본값을 씁니다: ${file}: ${(e as Error).message}`);
      return {};
    }
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(DEFAULTS, null, 2) + "\n", { flag: "wx" });
    } catch (e2) {
      log(`설정 파일을 만들지 못했습니다: ${file}: ${(e2 as Error).message}`);
    }
    return {};
  }
  try {
    const v: unknown = JSON.parse(raw);
    if (isTree(v)) return v;
    log(`설정 파일이 객체가 아니어서 기본값을 씁니다: ${file}`);
  } catch (e) {
    // 사용자가 고치던 파일일 수 있으므로 덮어쓰지 않는다.
    log(`설정 파일이 JSON이 아니어서 기본값을 씁니다: ${file}: ${(e as Error).message}`);
  }
  return {};
}

function merge(defaults: Tree, given: Tree, prefix: string, log: (line: string) => void): Tree {
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(defaults, key)) log(`모르는 설정 키를 무시합니다: ${prefix}${key}`);
  }
  const out: Tree = {};
  for (const [key, def] of Object.entries(defaults)) {
    const name = prefix + key;
    const value = Object.hasOwn(given, key) ? given[key] : undefined;
    if (isTree(def)) {
      if (value !== undefined && !isTree(value)) log(`설정 ${name}의 형식이 틀려 기본값을 씁니다`);
      out[key] = merge(def, isTree(value) ? value : {}, `${name}.`, log);
    } else if (value === undefined) {
      out[key] = structuredClone(def);
    } else if (RULES[name]!(value)) {
      out[key] = value;
    } else {
      log(`설정 ${name}의 형식이 틀려 기본값을 씁니다`);
      // 엔진의 이름이 틀렸으면 무엇을 바랐는지 모른다. 모델 없이도 늘 말할 수 있는 것을 쓴다.
      out[key] = name === "tts.engine" ? "system" : structuredClone(def);
    }
  }
  return out;
}

function expandPaths(tree: Tree, prefix: string, home: string, root: string): Tree {
  return Object.fromEntries(
    Object.entries(tree).map(([key, v]) => {
      const name = prefix + key;
      if (isTree(v)) return [key, expandPaths(v, `${name}.`, home, root)];
      return [key, RULES[name] === path ? expandPath(v as string, home, root) : v];
    }),
  );
}

function expandPath(p: string, home: string, root: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/")) return join(home, p.slice(2));
  if (p.startsWith("vendor/")) return join(root, p);
  return p;
}
