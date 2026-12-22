// 모니터링 화면을 Orca 탭으로 연다. scripts/open-monitor.sh가 부른다. 이미 열려 있으면 새로 열지 않고 그 탭을 앞으로 가져온다.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "../config.ts";
import type { Mine } from "../policy/classify.ts";
import { Runner } from "../policy/run.ts";
import { Orca, rows, text } from "../tools/orca.ts";

/** 사용자에게 보일 말. 열지 못했으면 ok가 거짓이다. */
export async function openMonitor(o: { runner: Runner; dataDir: string }): Promise<{ ok: boolean; text: string }> {
  const file = join(o.dataDir, "monitor", "monitor.html");
  if (!existsSync(file)) return { ok: false, text: `모니터링 화면이 아직 없습니다(${file}). 이 기능이 들어간 잭슨을 한 번 켜면 생깁니다.` };
  const url = pathToFileURL(file).href;
  const pages = new Set<string>();
  const nothing: ReadonlySet<string> = new Set();
  // Runner는 이 화면의 주소와, 주소를 확인한 탭에만 탭 명령을 허락한다(policy/classify.ts).
  const mine = (): Mine => ({ desk: null, terminals: nothing, dispatches: nothing, questions: nothing, commands: nothing, gitDirs: nothing, store: join(o.dataDir, "monitor"), screen: { url, pages } });
  const orca = new Orca(o.runner, mine);

  const list = await orca.call(["tab", "list", "--worktree", "all"]);
  if (!list.ok) return { ok: false, text: list.why };
  const page = rows(list.result.tabs).filter((t) => isFile(text(t.url), file)).map((t) => text(t.browserPageId)).find((p) => p !== undefined);
  if (page !== undefined) {
    pages.add(page);
    const r = await orca.call(["tab", "switch", "--page", page, "--focus"], "change");
    return r.ok ? { ok: true, text: "이미 열려 있는 모니터링 화면을 앞으로 가져왔습니다." } : { ok: false, text: r.why };
  }
  const ps = await orca.call(["worktree", "ps", "--limit", "100"]);
  if (!ps.ok) return { ok: false, text: ps.why };
  const at = text(rows(ps.result.worktrees).find((w) => w.isActive === true && w.isArchived !== true)?.worktreeId);
  if (at === undefined) return { ok: false, text: "Orca에서 지금 보이는 작업 공간이 없습니다. 작업 공간을 하나 연 뒤 다시 하세요." };
  const made = await orca.call(["tab", "create", "--url", url, "--worktree", `id:${at}`, "--focus"], "change");
  return made.ok ? { ok: true, text: "모니터링 화면을 Orca 탭으로 열었습니다." } : { ok: false, text: made.why };
}

function isFile(url: string | undefined, file: string): boolean {
  try {
    return url !== undefined && url.startsWith("file:") && fileURLToPath(url.replace(/[?#].*$/s, "")) === file;
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const log = (line: string): void => console.error(line);
  const { bins, dataDir } = loadConfig({ log });
  const { orca, git, gh, curl } = bins;
  const r = await openMonitor({ dataDir, runner: new Runner({ bins: { orca, git, gh, curl }, cwd: dataDir, env: process.env, log }) });
  (r.ok ? console.log : console.error)(r.text);
  process.exitCode = r.ok ? 0 : 1;
}
