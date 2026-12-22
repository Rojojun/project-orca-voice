// metrics.jsonl을 읽어 뗀 뒤 첫 소리까지의 시간, 최대 무음, 글자당 시간을 계산한다(설계 7절).
//   node scripts/latency-report.ts [metrics.jsonl …]
// 파일을 주지 않으면 설정의 dataDir에 있는 것을 읽는다.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../daemon/src/config.ts";
import type { Metric } from "../daemon/src/journal.ts";

/** 누를 때의 prepare()가 이보다 오래 걸렸으면 서버가 내려가 있던 것이다. 떠 있으면 1ms 안에 끝난다. */
const COLD_MS = 100;
const GOAL_FIRST_MS = 3_000;
const GOAL_SILENCE_MS = 5_000;

type Row = {
  keyUpAt: number;
  cold: boolean;
  /** 뗌부터 받아쓰기 끝까지. 말끝을 기다리는 시간도 들어 있다. */
  sttMs?: number;
  firstTextMs?: number;
  firstSentenceMs?: number;
  firstSoundMs?: number;
  /** 톡 눌러 말한 때의 말끝부터 판단까지 */
  quietMs?: number;
  tools: number;
  maxSilenceMs?: number;
};

const files = process.argv.slice(2);
if (files.length === 0) files.push(join(loadConfig().dataDir, "metrics.jsonl"));

const rows: Row[] = [];
const paces: { ms: number; chars: number }[] = [];
for (const f of files) {
  const metrics = readFileSync(f, "utf8").split("\n").flatMap((l): Metric[] => {
    try {
      return l === "" ? [] : [JSON.parse(l) as Metric];
    } catch {
      return []; // 데몬이 갑자기 꺼지면 마지막 줄이 잘릴 수 있다.
    }
  });
  rows.push(...readTurns(metrics));
  paces.push(...readPaces(metrics));
}

function readTurns(metrics: Metric[]): Row[] {
  const out: Row[] = [];
  let row: Row | null = null;
  let turnId = "";
  let cold = false;
  /** 마지막으로 소리가 끝난 시각. 소리가 나는 중이면 null */
  let quietSince: number | null = null;
  for (const m of metrics) {
    switch (m.ev) {
      case "key":
        if (m.down) {
          row = null; // 여기부터는 다음 발화다.
          cold = false;
        } else {
          row = { keyUpAt: m.at, cold, tools: 0 };
          turnId = "";
          quietSince = m.at;
        }
        break;
      case "stt_prepared":
        cold = m.ms > COLD_MS;
        if (row && cold) row.cold = true; // 떼고 나서야 적재가 끝났다.
        break;
      case "endpoint":
        if (row) row.quietMs = m.quietMs;
        break;
      case "stt":
        if (row && m.ok) row.sttMs = m.at - row.keyUpAt;
        break;
      case "turn":
        if (row && m.origin === "user" && turnId === "") {
          turnId = m.turnId;
          out.push(row);
        } else {
          row = null;
        }
        break;
      case "first_text":
        if (row && m.turnId === turnId) row.firstTextMs = m.at - row.keyUpAt;
        break;
      case "sentence":
        if (row && m.turnId === turnId) row.firstSentenceMs ??= m.at - row.keyUpAt;
        break;
      case "tool":
        if (row && m.turnId === turnId) row.tools++;
        break;
      case "play_started":
        if (!row || m.turnId !== turnId) break;
        if (m.source !== "pulse") row.firstSoundMs ??= m.at - row.keyUpAt; // 진행음은 침묵만 막는다.
        if (quietSince !== null) row.maxSilenceMs = Math.max(row.maxSilenceMs ?? 0, m.at - quietSince);
        quietSince = null;
        break;
      case "play_ended":
        if (row) quietSince = m.at;
        break;
    }
  }
  return out;
}

function readPaces(metrics: Metric[]): { ms: number; chars: number }[] {
  const started = new Map<string, { at: number; chars: number }>();
  const out: { ms: number; chars: number }[] = [];
  for (const m of metrics) {
    if (m.ev === "play_started" && m.source !== "pulse") started.set(m.id, m);
    if (m.ev !== "play_ended" || m.outcome !== "done") continue;
    const s = started.get(m.id);
    if (s) out.push({ ms: m.at - s.at, chars: s.chars });
    started.delete(m.id);
  }
  return out;
}

const median = (xs: number[]): number => {
  const s = xs.toSorted((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const sec = (ms: number | undefined): string => (ms === undefined ? "-" : (ms / 1000).toFixed(2));
const values = (xs: Row[], key: "firstSoundMs" | "maxSilenceMs"): number[] => xs.map((r) => r[key]).filter((v) => v !== undefined);

function summary(name: string, xs: Row[]): void {
  const first = values(xs, "firstSoundMs");
  if (first.length === 0) {
    console.log(`${name}: 없음`);
    return;
  }
  const m = median(first);
  console.log(`${name}: ${first.length}회, 중앙값 ${sec(m)}초 (목표 3초 이하: ${m <= GOAL_FIRST_MS ? "충족" : "미달"}), 최소 ${sec(Math.min(...first))}, 최대 ${sec(Math.max(...first))}`);
}

console.log("뗀 시각을 0으로 한 시간(초)\n");
console.log("| # | 서버 | 받아쓰기 끝 | 첫 글자 | 첫 문장 | 첫 소리 | 도구 | 최대 무음 |");
console.log("|---|---|---|---|---|---|---|---|");
for (const [i, r] of rows.entries()) {
  console.log(`| ${i + 1} | ${r.cold ? "내려가 있었음" : "떠 있음"} | ${sec(r.sttMs)} | ${sec(r.firstTextMs)} | ${sec(r.firstSentenceMs)} | ${sec(r.firstSoundMs)} | ${r.tools} | ${sec(r.maxSilenceMs)} |`);
}
console.log("");
summary("첫 소리, 서버가 떠 있을 때", rows.filter((r) => !r.cold));
summary("첫 소리, 서버를 내린 뒤의 첫 발화", rows.filter((r) => r.cold));
const taps = rows.filter((r) => r.quietMs !== undefined && r.firstSoundMs !== undefined);
if (taps.length > 0) {
  // 이 발화의 0은 말이 끝났다고 판단한 때다.
  console.log(`톡 눌러 말한 발화: ${taps.length}회, 첫 소리 중앙값은 판단부터 ${sec(median(taps.map((r) => r.firstSoundMs!)))}초, 실제 말끝부터 ${sec(median(taps.map((r) => r.firstSoundMs! + r.quietMs!)))}초`);
}
const silent = rows.filter((r) => r.firstSoundMs === undefined).length;
if (silent > 0) console.log(`소리가 나지 않은 발화: ${silent}회 (중간에 다시 누른 것 포함)`);
const silences = values(rows, "maxSilenceMs");
if (silences.length > 0) {
  const worst = Math.max(...silences);
  console.log(`최대 무음: ${sec(worst)}초 (목표 5초 이하: ${worst <= GOAL_SILENCE_MS ? "충족" : "미달"})`);
}
if (paces.length > 0) {
  const ms = paces.reduce((s, p) => s + p.ms, 0);
  const chars = paces.reduce((s, p) => s + p.chars, 0);
  console.log(`글자당 시간: ${Math.round(ms / chars)}ms (${paces.length}문장, ${chars}자)`);
}
