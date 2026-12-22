// 가짜 orca(test/fakes/orca)가 낼 답. 필드의 모양은 Orca 1.4.287에서 받은 것과 같다.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { jsonl, replaceFile } from "./jsonl.ts";

export const FAKE_ORCA = resolve(import.meta.dirname, "../test/fakes/orca");

/** 명령의 앞부분 → 답. raw는 그대로 낸다. */
export type Replies = Record<string, { result?: unknown; error?: { code: string; message: string }; raw?: string; code?: number; delayMs?: number }>;

export type FakeAgent = {
  /** 과제의 이름. 없으면 직접 띄운 에이전트다. */
  task?: string;
  title?: string;
  state?: string;
  doing?: string;
  last?: string;
  says?: string[];
  /** 어느 작업 공간에 있는가. 기본은 첫 번째 */
  at?: number;
};

export type FakeWorld = {
  spaces?: { name: string; path: string; active?: boolean }[];
  agents?: FakeAgent[];
  /** 이미 끝난 워커의 과제 이름 */
  finished?: string[];
  terminals?: { title: string; screen?: string }[];
};

export const spaceId = (path: string): string => `repo-1::${path}`;
export const terminalOf = (i: number): string => `term_agent${i}`;

export function replies(world: FakeWorld): Replies {
  const spaces = world.spaces ?? [{ name: "blog", path: "/work/blog", active: true }];
  const agents = world.agents ?? [];
  const at = (a: FakeAgent): string => spaceId(spaces[a.at ?? 0]!.path);
  const out: Replies = {
    "worktree ps": {
      result: {
        worktrees: spaces.map((s, i) => ({
          worktreeId: spaceId(s.path), path: s.path, displayName: s.name, isActive: s.active ?? false, isArchived: false,
          agents: agents.flatMap((a, n) => (a.at ?? 0) !== i ? [] : [{
            address: terminalOf(n), orcaSessionId: `session-${n}`, state: a.state ?? "working", agentType: "claude",
            taskTitle: a.task ?? null, displayName: a.task ?? null, conversationName: a.title ?? `worker-task_${n}`,
            lastAssistantMessage: a.last ?? null, programStatus: a.doing ? { state: "working", message: a.doing } : undefined,
          }]),
        })),
      },
    },
    "agent list": { result: { agents: agents.map((a, n) => ({ orcaSessionId: `session-${n}`, state: a.state ?? "working", worktreeId: at(a), title: a.title ?? `worker-task_${n}` })) } },
    "orchestration worker-list": {
      result: {
        workers: [
          ...agents.flatMap((a, n) => (a.task ? [{ dispatchId: `ctx_live${n}`, taskId: `task_live${n}`, runId: "run_1", workerState: "ready", agentTerminalHandle: terminalOf(n) }] : [])),
          ...(world.finished ?? []).map((_, n) => ({ dispatchId: `ctx_done${n}`, taskId: `task_done${n}`, runId: "run_1", workerState: "succeeded", agentTerminalHandle: null, projection: { workspace: { id: spaceId(spaces[0]!.path) } } })),
        ],
      },
    },
    "orchestration task-list": { result: { tasks: (world.finished ?? []).map((title, n) => ({ id: `task_done${n}`, status: "completed", title })) } },
    "terminal list": {
      result: {
        terminals: [
          ...agents.map((a, n) => ({ handle: terminalOf(n), title: a.title ?? "", worktreeId: at(a) })),
          ...(world.terminals ?? []).map((t, n) => ({ handle: `term_plain${n}`, title: t.title, worktreeId: spaceId(spaces[0]!.path) })),
        ],
      },
    },
    $tabs: {}, // 탭은 testkit/fake-bin.mjs가 흉내 낸다. error나 delayMs를 주면 그렇게 답한다.
    "file open": { result: {} },
    "file diff": { result: {} },
    "terminal switch": { result: {} },
    "worktree activate": { result: {} },
  };
  agents.forEach((a, n) => {
    out[`agent read orca_session_id:session-${n}`] = { result: { entries: (a.says ?? []).map((text) => ({ kind: "message", role: "assistant", text })) } };
    out[`terminal read --terminal ${terminalOf(n)}`] = { result: { terminal: { tail: ["❯ 화면"] } } };
  });
  (world.finished ?? []).forEach((title, n) => {
    out[`orchestration worker-read --dispatch ctx_done${n}`] = {
      result: { source: "transcript", transcript: { messages: [{ role: "tool", blocks: [{ type: "tool-result", output: "긴 결과" }] }, { role: "assistant", blocks: [{ type: "text", text: `${title} 작업을 마쳤습니다.` }] }] } },
    };
  });
  (world.terminals ?? []).forEach((t, n) => (out[`terminal read --terminal term_plain${n}`] = { result: { terminal: { tail: (t.screen ?? "").split("\n") } } }));
  return out;
}

export const ORCA_OFF: Replies = Object.fromEntries(
  ["worktree", "agent", "orchestration", "terminal", "file", "status"].map((k) => [k, { error: { code: "runtime_unavailable", message: "Orca is not running" } }]),
);

/** 한 폴더에 답과 기록을 둔다. */
export class FakeOrca {
  dir: string;
  constructor(dir: string, first: Replies = replies({})) {
    this.dir = dir;
    this.answer(first);
  }
  get env(): Record<string, string> {
    return { ORCA_VOICE_FAKE_LOG: join(this.dir, "orca.jsonl"), ORCA_VOICE_FAKE_REPLIES: join(this.dir, "orca-replies.json") };
  }
  answer(r: Replies): void {
    replaceFile(join(this.dir, "orca-replies.json"), JSON.stringify(r));
  }
  /** 실제로 실행된 명령 */
  calls(): string[][] {
    return jsonl<{ args: string[] }>(join(this.dir, "orca.jsonl")).map((l) => l.args);
  }
  /** 열려 있는 탭 */
  tabs(): { browserPageId: string; url: string; worktreeId: string; cards: number[]; focused?: { target: string; at?: number; got: number }[] }[] {
    const file = join(this.dir, "orca-replies.json.tabs");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  }
  setTabs(tabs: ReturnType<FakeOrca["tabs"]>): void {
    replaceFile(join(this.dir, "orca-replies.json.tabs"), JSON.stringify(tabs));
  }
  /** 읽기가 아닌 명령. 순서대로 한 줄씩 */
  changes(): string[] {
    return this.calls().filter((a) => !/^(?:worktree ps|agent (?:list|read)|orchestration (?:worker-(?:list|read)|task-list)|terminal (?:list|read)|tab list)\b/.test(a.join(" "))).map((a) => a.join(" "));
  }
}
