// 글을 보여 주는 화면 하나(proposals/002-channels.md 4절). 파일 하나와 Orca 탭 하나를 이어서 갱신한다.
// 알 수 있는 것은 "더해졌다"까지다. 사용자가 보고 있는지는 알 수 없다.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Mine } from "../policy/classify.ts";
import type { Runner } from "../policy/run.ts";
import { Orca, rows, text } from "../tools/orca.ts";
import type { Json, Reply } from "../tools/orca.ts";
import { MAX_CARDS, cardsIn, markdown, page } from "./render.ts";
import type { Card } from "./render.ts";
import { Shown, figureHtml } from "./figure.ts";
import type { Figure } from "./figure.ts";

export type ScreenOptions = {
  runner: Runner;
  dataDir: string;
  log: (line: string) => void;
  /** 사용자가 보여 달라고 한 글이 더해졌다. Orca를 앞으로 가져온다. */
  onShown: () => void;
  /** 화면을 바꾸면 안 되는 동안 끝나지 않는다. 승인을 묻는 중에는 화면을 바꾸지 않는다. */
  quiet?: () => Promise<void>;
  now?: () => number;
};

/** 새 탭이 글을 읽어 들이기를 기다리는 간격과 횟수 */
const LOAD = { ms: 100, tries: 15 };
const TIMEOUT_MS = 4_000;
/** 앞서 더하지 못한 글은 이만큼까지만 함께 더해 본다. */
const CATCH_UP = 5;

/** 미리 읽은 Orca의 상태를 믿는 시간. 그 뒤에는 다시 읽는다. */
const FRESH_MS = 10_000;

type Tab = { page: string; place: string };

export class Screen {
  #o: Required<ScreenOptions>;
  #orca: Orca;
  #file: string;
  #url: string;
  #cards: Card[] | null = null;
  /** 우리 화면을 연 탭. 주소를 확인한 것만 들어간다. */
  #pages = new Set<string>();
  /** 파일에는 있지만 열린 탭에는 없는 글 */
  #behind: Card[] = [];
  #tail: Promise<unknown> = Promise.resolve();
  /** 마지막으로 더한 탭. 강조는 여기에 한다. */
  #tab: string | undefined;
  #figure = new Shown();
  #looked: { at: number; state: Promise<[Reply, Reply]> } | null = null;

  constructor(options: ScreenOptions) {
    this.#o = { now: Date.now, quiet: async () => {}, ...options };
    const dir = join(options.dataDir, "visuals");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#file = join(dir, "screen.html");
    this.#url = pathToFileURL(this.#file).href;
    const nothing: ReadonlySet<string> = new Set();
    const mine = (): Mine => ({
      desk: null, terminals: nothing, dispatches: nothing, questions: nothing, commands: nothing, gitDirs: nothing, store: dir,
      screen: { url: this.#url, pages: this.#pages },
    });
    this.#orca = new Orca(options.runner, mine);
  }

  /** 곧 글을 더한다. 어디에 더할지를 글이 다 쓰이기 전에 읽어 둔다. 아무것도 바꾸지 않는다. */
  prepare(): void {
    this.#looked = { at: performance.now(), state: this.#look() };
  }

  #look(): Promise<[Reply, Reply]> {
    return Promise.all([this.#call(["worktree", "ps", "--limit", "100"], "read"), this.#call(["tab", "list", "--worktree", "all"], "read")]);
  }

  /** 글 하나를 더한다. 앞의 것이 끝난 뒤에 한다. show면 사용자가 보여 달라고 한 것이라 앞으로 가져온다. */
  async add(note: { title: string; body: string }, show: boolean, signal: AbortSignal): Promise<boolean> {
    return (await this.#enqueue(note.title, () => markdown(note.body), show, signal)).ok;
  }

  /** 그림 하나를 같은 화면에 더한다. 더해지면 말의 [[s2]] 표시가 이 그림을 가리킨다. */
  async draw(figure: Figure, show: boolean, signal: AbortSignal): Promise<{ ok: true; card: number } | { ok: false; why: string }> {
    const r = await this.#enqueue(figure.title, () => figureHtml(figure), show, signal);
    if (r.ok) this.#figure.set(r.card, figure);
    return r;
  }

  /** 말의 표시가 가리키는 구역. 화면에 그림이 없거나 그런 구역이 없으면 undefined */
  part(mark: string): string | undefined {
    return this.#figure.find(mark);
  }

  /** 구역을 강조한다. at이 있으면 그때까지 페이지가 기다린다. 앞으로 가져오지 않는다. */
  focus(target: string, at?: number): void {
    if (this.#tab === undefined) return;
    const expression = `ov.focus(${JSON.stringify(target)}${at === undefined ? "" : `,${at}`})`;
    void this.#call(["eval", "--page", this.#tab, "--expression", expression], "change").then((r) => {
      if (!r.ok) this.#o.log(`강조하지 못함: ${r.why}`);
    });
  }

  #enqueue(title: string, html: () => string, show: boolean, signal: AbortSignal): Promise<{ ok: true; card: number } | { ok: false; why: string }> {
    const work = this.#tail.then(async () => {
      if (signal.aborted) return { ok: false as const, why: "사용자가 끊어서 더하지 않았다." };
      const now = this.#o.now();
      this.#cards ??= this.#load();
      const card: Card = { id: Math.max(now, (this.#cards.at(-1)?.id ?? 0) + 1), title, html: html(), at: now };
      const why = await this.#add(card, show).catch((e: unknown) => String(e));
      if (why === null) return { ok: true as const, card: card.id };
      this.#o.log(`화면에 더하지 못함: ${why}`);
      return { ok: false as const, why };
    });
    this.#tail = work;
    return work;
  }

  /** 더하지 못했으면 그 이유 */
  async #add(card: Card, show: boolean): Promise<string | null> {
    this.#cards = [...this.#cards!, card].slice(-MAX_CARDS);
    this.#save();
    this.#behind = [...this.#behind, card].slice(-CATCH_UP);

    const looked = this.#looked;
    this.#looked = null; // 한 번만 쓴다. 이 글을 더하고 나면 탭이 달라질 수 있다.
    const [ps, list] = await (looked && performance.now() - looked.at < FRESH_MS ? looked.state : this.#look());
    if (!ps.ok) return ps.why;
    if (!list.ok) return list.why;
    const here = rows(ps.result.worktrees).find((w) => w.isActive === true && w.isArchived !== true);
    const at = here && text(here.worktreeId);
    const tabs = this.#ours(list.result);
    this.#pages = new Set(tabs.map((t) => t.page));
    const keep = at === undefined ? tabs.at(-1) : tabs.findLast((t) => t.place === at);

    let shown = false;
    let tab: string | undefined;
    if (keep && (await this.#catchUp(keep.page))) tab = keep.page;
    else {
      if (at === undefined) return "지금 화면에 보이는 작업 공간이 없다.";
      const made = await this.#call(["tab", "create", "--url", this.#url, "--worktree", `id:${at}`, "--split", "right", "--focus"], "change");
      tab = made.ok ? text(made.result.browserPageId) : undefined;
      if (tab === undefined) return made.ok ? "새 탭의 번호를 알 수 없다." : made.why;
      this.#pages.add(tab);
      shown = true;
      // 새 탭은 파일에서 글을 모두 읽는다. 읽어 들였는지는 같은 글을 다시 더해 보고 확인한다.
      let loaded = false;
      for (let i = 0; i < LOAD.tries && !loaded; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, LOAD.ms));
        loaded = await this.#put(tab, card);
      }
      if (!loaded) return "새 탭이 글을 읽어 들이지 못했다.";
      this.#behind = [];
    }
    this.#tab = tab;
    // 다른 작업 공간에 남은 탭과, 읽어 들이지 못하는 탭을 닫는다. 주소를 확인한 우리 탭뿐이다.
    for (const t of tabs) if (t.page !== tab && (await this.#call(["tab", "close", "--page", t.page], "change")).ok) this.#pages.delete(t.page);
    if (show) {
      if (!shown) await this.#call(["tab", "switch", "--page", tab, "--focus"], "change");
      this.#o.onShown();
    }
    return null;
  }

  /** 열린 탭에 없는 글을 오래된 것부터 더한다. */
  async #catchUp(page: string): Promise<boolean> {
    while (this.#behind[0]) {
      if (!(await this.#put(page, this.#behind[0]))) return false;
      this.#behind.shift();
    }
    return true;
  }

  async #put(page: string, card: Card): Promise<boolean> {
    const r = await this.#call(["eval", "--page", page, "--expression", `ov.add(${JSON.stringify(card)})`], "change");
    return r.ok && String(r.result.result) === String(card.id);
  }

  #ours(result: Json): Tab[] {
    return rows(result.tabs).flatMap((t) => {
      const [page, url, place] = [text(t.browserPageId), text(t.url), text(t.worktreeId)];
      return page !== undefined && url !== undefined && this.#isOurs(url) ? [{ page, place: place ?? "" }] : [];
    });
  }

  #isOurs(url: string): boolean {
    try {
      return url.startsWith("file:") && fileURLToPath(url.replace(/[?#].*$/s, "")) === this.#file;
    } catch {
      return false;
    }
  }

  async #call(args: string[], upTo: "read" | "change"): Promise<Reply> {
    if (upTo === "change") await this.#o.quiet();
    return this.#orca.call(args, upTo, { timeoutMs: TIMEOUT_MS });
  }

  #load(): Card[] {
    try {
      return cardsIn(readFileSync(this.#file, "utf8"));
    } catch {
      return []; // 아직 없다.
    }
  }

  /** 임시 이름으로 쓰고 바꿔치기해서, 읽는 중인 탭이 반쯤 쓴 파일을 보지 않게 한다. */
  #save(): void {
    const next = `${this.#file}.new`;
    writeFileSync(next, page(this.#cards!, randomBytes(16).toString("base64")), { mode: 0o600 });
    renameSync(next, this.#file);
  }
}
