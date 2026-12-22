// 눈으로 보는 모니터링 화면에 줄 것을 모은다. 이미 있는 기록(conversation.log, metrics.jsonl, workers/index.json)을 읽기만 하고,
// monitor/ 폴더에 화면(monitor.html)과 데이터(data.js)를 쓴다. 화면은 data.js를 1초마다 다시 읽는다. 포트를 열지 않는다.
// 이 화면 때문에 대화가 멈추면 안 되므로, 여기서 생긴 오류는 기록만 하고 밖으로 던지지 않는다.
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MachineState, StateName } from "../machine.ts";
import { monitorPage } from "./page.ts";

/** 화면에 보이는 상태. 이름은 앱(Hud.swift)과 같다. */
export type Shown = "preparing" | "idle" | "listening" | "transcribing" | "thinking" | "speaking" | "asking" | "executing" | "off";

const SHOWN: Record<StateName, Shown> = {
  Idle: "idle", Listening: "listening", Transcribing: "transcribing", Thinking: "thinking", Speaking: "speaking",
  Asking: "asking", AwaitAnswer: "asking", ConfirmListening: "listening", Judging: "transcribing", Grace: "asking", Executing: "executing",
};

/** day는 이 줄부터 날이 바뀌었다는 뜻이다. 기록에는 시각만 있어 며칠인지는 알 수 없다. */
export type Line = { id: number; time: string; who: string; text: string; day?: true };
export type WorkerRow = { id: string; name: string; place: string; state: string; startedAt: number; endedAt?: number; question?: string; questions: number; lost: number };
export type History = { at: number; id: string; name: string; what: string };
export type MonitorData = {
  /** 화면의 판. 다르면 화면이 스스로 다시 연다. */
  page: string;
  /** 데몬을 켠 때. 달라지면 줄 번호를 처음부터 다시 센다. */
  boot: number;
  at: number;
  state: { name: Shown; since: number; about?: string };
  lines: Line[];
  workers: WorkerRow[];
  history: History[];
};

const MAX_LINES = 400;
const MAX_HISTORY = 300;
/** 처음 켤 때 읽는 대화 기록의 끝부분 */
const FIRST_BYTES = 400_000;
const LOOK_MS = 500;
/** 바뀐 것이 없어도 이만큼마다 써서 데몬이 살아 있음을 알린다. 화면은 10초가 지나면 끊겼다고 보여 준다. */
const BEAT_MS = 3_000;

/** metrics.jsonl의 worker 가운데 이력에 남길 것 */
const EVENTS = new Set(["done", "failed", "gone", "stopped", "question", "answer", "escalation", "message", "lost", "restored"]);
const ENDS = new Set(["done", "failed", "gone", "stopped"]);

/** 뒤에 덧붙기만 하는 파일에서 새로 생긴 줄을 읽는다. 다 쓰지 않은 마지막 줄은 다음에 읽는다. */
export class Tail {
  #path: string;
  #at: number | null = null;
  #firstBytes: number;

  constructor(path: string, firstBytes = Infinity) {
    this.#path = path;
    this.#firstBytes = firstBytes;
  }

  /** at은 줄이 시작하는 자리(바이트) */
  read(): { at: number; text: string }[] {
    let fd: number;
    try {
      fd = openSync(this.#path, "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    try {
      const { size } = fstatSync(fd);
      let from = this.#at ?? Math.max(0, size - this.#firstBytes);
      const middle = this.#at === null && from > 0;
      if (size < from) from = 0; // 새로 쓴 파일이다.
      if (size === from) return [];
      const buf = Buffer.alloc(size - from);
      const data = buf.subarray(0, readSync(fd, buf, 0, buf.length, from));
      const out: { at: number; text: string }[] = [];
      let start = 0;
      if (middle) {
        start = data.indexOf(10) + 1; // 가운데부터 읽었으므로 잘린 첫 줄을 버린다.
        if (start === 0) return [];
      }
      for (let end = data.indexOf(10, start); end !== -1; end = data.indexOf(10, start)) {
        out.push({ at: from + start, text: data.toString("utf8", start, end) });
        start = end + 1;
      }
      this.#at = from + start;
      return out;
    } finally {
      closeSync(fd);
    }
  }
}

type Saved = { names: Record<string, string>; events: { at: number; id: string; what: string }[] };

export class Monitor {
  #dir: string;
  #dataDir: string;
  #log: (line: string) => void;
  #now: () => number;
  #page = "";
  #boot: number;
  #state: MonitorData["state"];
  #ready = false;
  #talk: Tail;
  #metrics: Tail;
  #lines: Line[] = [];
  #workers: WorkerRow[] = [];
  #index = "";
  #saved: Saved = { names: {}, events: [] };
  #seen = new Set<string>();
  #dirty = true;
  #wroteAt = 0;
  #soon: NodeJS.Timeout | undefined;
  #timer: NodeJS.Timeout | undefined;
  #broken = "";
  #closed = false;

  constructor(o: { dataDir: string; log: (line: string) => void; now?: () => number }) {
    this.#dataDir = o.dataDir;
    this.#dir = join(o.dataDir, "monitor");
    this.#log = o.log;
    this.#now = o.now ?? Date.now;
    this.#boot = this.#now();
    this.#state = { name: "preparing", since: this.#boot };
    this.#talk = new Tail(join(o.dataDir, "conversation.log"), FIRST_BYTES);
    this.#metrics = new Tail(join(o.dataDir, "metrics.jsonl"));
    this.#safely(() => {
      mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
      const { html, version } = monitorPage();
      this.#page = version;
      this.#put("monitor.html", html);
      this.#load();
      this.#events(new Tail(join(o.dataDir, "metrics.jsonl.1")).read()); // 앞서 넘긴 기록에만 남은 것
    });
    this.look();
    this.#timer = setInterval(() => this.look(), LOOK_MS).unref();
  }

  // ---- 데몬이 부르는 것 ----

  /** 앱에 준비됐다고 알렸다. */
  ready(): void {
    this.#ready = true;
    if (this.#state.name === "preparing") this.#show("idle");
  }

  state(s: Pick<MachineState, "name" | "action">): void {
    if (this.#closed || !this.#ready) return;
    this.#show(SHOWN[s.name], s.action?.question);
  }

  /** 끝낸다. 꺼졌다고 적어 두어 화면이 마지막 상태를 지금 것으로 보이지 않게 한다. */
  close(): void {
    if (this.#closed) return;
    clearInterval(this.#timer);
    clearTimeout(this.#soon);
    this.#show("off");
    clearTimeout(this.#soon);
    this.#closed = true;
    this.look();
  }

  // ---- 모으기 ----

  /** 기록을 살펴보고, 바뀌었거나 때가 됐으면 쓴다. */
  look(): void {
    this.#safely(() => {
      this.#read();
      const now = this.#now();
      if (!this.#dirty && now - this.#wroteAt < BEAT_MS) return;
      this.#put("data.js", `ovMonitor(${JSON.stringify(this.data()).replaceAll("<", "\\u003c")});\n`);
      this.#dirty = false;
      this.#wroteAt = now;
    });
  }

  data(): MonitorData {
    const { names, events } = this.#saved;
    return {
      page: this.#page, boot: this.#boot, at: this.#now(), state: this.#state, lines: this.#lines, workers: this.#workers,
      history: events.slice(-MAX_HISTORY).map((e) => ({ ...e, name: names[e.id] ?? "이름을 모르는 워커" })),
    };
  }

  #show(name: Shown, about?: string): void {
    const s = this.#state;
    if (s.name === name && s.about === about) return;
    this.#state = { name, since: s.name === name ? s.since : this.#now(), ...(about === undefined ? {} : { about }) };
    this.#dirty = true;
    // 짧은 사이에 여러 번 바뀌면 마지막 것만 쓴다.
    clearTimeout(this.#soon);
    this.#soon = setTimeout(() => this.look(), 50).unref();
  }

  #read(): void {
    const said = this.#talk.read();
    if (said.length > 0) {
      for (const l of said) {
        const m = /^(\d\d:\d\d:\d\d) ([^:]{1,10}): (.*)$/s.exec(l.text);
        if (!m) continue;
        const [, time, who, text] = m as unknown as [string, string, string, string];
        const last = this.#lines.at(-1);
        this.#lines.push({ id: l.at, time, who, text, ...(last && time < last.time ? { day: true as const } : {}) });
      }
      this.#lines = this.#lines.slice(-MAX_LINES);
      this.#dirty = true;
    }
    const more = this.#events(this.#metrics.read());
    if (this.#readIndex() || more) {
      this.#rows();
      this.#save();
      this.#dirty = true;
    }
  }

  #events(lines: { text: string }[]): boolean {
    let any = false;
    for (const { text } of lines) {
      if (!text.includes('"ev":"worker"')) continue;
      let m: { at?: unknown; what?: unknown; id?: unknown };
      try {
        m = JSON.parse(text) as typeof m;
      } catch {
        continue;
      }
      if (typeof m.at === "number" && typeof m.id === "string" && typeof m.what === "string" && EVENTS.has(m.what)) any = this.#add(m.at, m.id, m.what) || any;
    }
    return any;
  }

  #add(at: number, id: string, what: string): boolean {
    const key = `${at} ${id} ${what}`;
    if (this.#seen.has(key)) return false;
    this.#seen.add(key);
    this.#saved.events.push({ at, id, what });
    return true;
  }

  /** 워커의 기록이 바뀌었으면 true */
  #readIndex(): boolean {
    let raw: string;
    try {
      raw = readFileSync(join(this.#dataDir, "workers", "index.json"), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw e;
    }
    if (raw === this.#index) return false;
    this.#index = raw;
    const list = (JSON.parse(raw) as { workers?: { id: string; name: string; place: string; state: string; questions?: { text: string }[]; lost?: unknown[] }[] }).workers ?? [];
    this.#workers = list.map((w) => {
      this.#saved.names[w.id] = w.name;
      const startedAt = parseInt(w.id, 36); // 번호의 앞부분이 만든 시각이다(worker/index.ts).
      this.#add(startedAt, w.id, "created");
      const question = w.questions?.[0]?.text;
      return { id: w.id, name: w.name, place: w.place, state: w.state, startedAt, questions: w.questions?.length ?? 0, lost: w.lost?.length ?? 0, ...(question === undefined ? {} : { question }) };
    });
    return true;
  }

  #rows(): void {
    const s = this.#saved;
    s.events.sort((a, b) => a.at - b.at);
    s.events = s.events.slice(-MAX_HISTORY * 2);
    for (const w of this.#workers) {
      delete w.endedAt;
      const end = w.state === "working" ? undefined : s.events.findLast((e) => e.id === w.id && ENDS.has(e.what));
      if (end) w.endedAt = end.at;
    }
  }

  // ---- 파일 ----

  /** 워커의 기록은 7일 뒤에 지워지므로, 이름과 이력은 따로 남긴다. */
  #load(): void {
    try {
      const v = JSON.parse(readFileSync(join(this.#dir, "history.json"), "utf8")) as Saved;
      if (!Array.isArray(v.events) || typeof v.names !== "object" || v.names === null) return;
      this.#saved.names = v.names;
      for (const e of v.events) this.#add(e.at, e.id, e.what);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") this.#log(`모니터의 이력을 읽지 못해 남은 기록으로 다시 만듭니다: ${String(e)}`);
    }
  }

  #save(): void {
    const { events, names } = this.#saved;
    const ids = new Set([...events.map((e) => e.id), ...this.#workers.map((w) => w.id)]);
    this.#saved.names = Object.fromEntries(Object.entries(names).filter(([id]) => ids.has(id)));
    this.#put("history.json", JSON.stringify(this.#saved));
  }

  /** 읽는 중인 화면이 반쯤 쓴 파일을 보지 않게 바꿔치기한다. */
  #put(name: string, body: string): void {
    const path = join(this.#dir, name);
    writeFileSync(`${path}.new`, body, { mode: 0o600 });
    renameSync(`${path}.new`, path);
  }

  /** 같은 오류를 0.5초마다 적지 않는다. */
  #safely(f: () => void): void {
    try {
      f();
      this.#broken = "";
    } catch (e) {
      if (this.#broken !== String(e)) this.#log(`모니터링 화면을 갱신하지 못함: ${String(e)}`);
      this.#broken = String(e);
    }
  }
}
