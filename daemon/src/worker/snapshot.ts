// 삭제에 대비한 사본(설계 8절 4겹). 워커가 스크립트로 지운 파일과 브랜치, 망가뜨린 git 기록은 막지 못하므로, 찾아서 알리고 되돌린다.
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { lstat, mkdir, open, readdir, readlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { BUNDLE_FETCH } from "../policy/classify.ts";
import type { GitPlace } from "../policy/git.ts";
import { realest } from "../policy/secrets.ts";
import { AUTORUN_FILE, inside, writeOnly } from "./confine.ts";
import type { Ground } from "./confine.ts";
import { checkRepo, newRepos, readRefs } from "./git-health.ts";
import type { GitLoss, RepoSnap } from "./git-health.ts";
import { beside } from "./put-back.ts";
import type { Item } from "./put-back.ts";

export type Snap = {
  at: number;
  /** 작업 폴더의 사본 */
  copy: string;
  /** 브랜치와 태그의 이름 → 커밋. git이 아니면 비어 있다. */
  refs: Record<string, string>;
  bundle: string | null;
  /** 원본 저장소와 하위 저장소. 앞의 것이 원본이다. */
  repos?: RepoSnap[];
};

export type Lost = {
  /** 작업 폴더 안의 경로 */
  files: string[];
  /** 남아 있지만 내용이 비워진 파일 */
  emptied: string[];
  /** 다시 만들 수 있는 폴더. 되돌리지 않고 알리기만 한다. */
  caches: string[];
  /** 원본 저장소의 refs/heads/… */
  refs: string[];
  /** 망가진 git 기록과, 하위 저장소에서 사라진 브랜치 */
  git?: GitLoss[];
};

const keyOf = (g: GitLoss): string => `${g.gitDir}\n${g.path}`;
export const countLost = (l: Lost): number => l.files.length + l.emptied.length + l.refs.length + (l.git?.length ?? 0);
export const nothingLost = (l: Lost): boolean => countLost(l) === 0;

/** 이미 알린 것을 뺀 나머지 */
export function without(l: Lost, known: Lost[]): Lost {
  const drop = <T>(all: T[], had: T[], key: (x: T) => unknown = (x) => x): T[] => {
    const k = new Set(had.map(key));
    return all.filter((x) => !k.has(key(x)));
  };
  return {
    files: drop(l.files, known.flatMap((k) => k.files)), emptied: drop(l.emptied, known.flatMap((k) => k.emptied)), caches: l.caches,
    refs: drop(l.refs, known.flatMap((k) => k.refs)), git: drop(l.git ?? [], known.flatMap((k) => k.git ?? []), keyOf),
  };
}

/** 설치하거나 빌드하면 다시 생기는 폴더. 견주지 않는다. */
const CACHES = new Set(["node_modules", ".gradle", ".next", "__pycache__", ".venv", ".pytest_cache", ".turbo"]);
const COPY_MS = 300_000;

/** 워커를 띄우기 전에 부른다. 실패하면 워커를 띄우지 않는다. nested는 confine.ts의 survey가 찾은 하위 저장소다. */
export async function takeSnapshot(g: Ground, nested: GitPlace[], to: string): Promise<{ ok: true; snap: Snap } | { ok: false; why: string }> {
  await mkdir(to, { recursive: true, mode: 0o700 });
  const { dir, place } = g;
  const snap: Snap = { at: Date.now(), copy: join(to, "copy"), refs: {}, bundle: null, repos: [] };
  // 새 작업 공간의 기록은 작업 폴더 밖의 원본에 있다. 워커가 쓸 수 있으므로 함께 복사한다. 원본에 add만 해 둔 것도 여기서 살린다.
  const far = place !== null && !inside(dir, place.commonDir) ? join(to, "git") : null;
  const [ok, okFar, noted] = await Promise.all([clone(g, dir, snap.copy), far === null ? true : clone(g, place!.commonDir, far), place ? noteRefs(g, place, snap, to) : null]);
  if (!ok) return { ok: false, why: "작업 폴더의 사본을 만들지 못했다. 사본 없이는 지워진 파일을 되돌릴 수 없어 워커를 띄우지 않았다." };
  if (!okFar) return { ok: false, why: "원본 저장소의 git 기록을 복사하지 못했다. 망가졌을 때 되돌릴 수 없어 워커를 띄우지 않았다." };
  if (noted !== null) return { ok: false, why: noted };
  for (const p of [...(place ? [place] : []), ...nested]) {
    // 다른 곳에 기록이 있는 작업 공간은 워커가 그 기록에 쓸 수 없다.
    const copy = inside(dir, p.commonDir) ? join(snap.copy, relative(dir, p.commonDir)) : far !== null && inside(place!.commonDir, p.commonDir) ? join(far, relative(place!.commonDir, p.commonDir)) : null;
    if (copy === null || snap.repos!.some((r) => r.place.commonDir === p.commonDir)) continue;
    const refs = p === place ? { ok: true as const, refs: snap.refs } : await readRefs(g.gitAt(p));
    snap.repos!.push({ place: p, copy, refs: refs.ok ? refs.refs : {} });
  }
  return { ok: true, snap };
}

/** 브랜치의 이름을 적고 커밋을 묶어 둔다. 실패하면 그 이유 */
async function noteRefs(g: Ground, place: GitPlace, snap: Snap, to: string): Promise<string | null> {
  const git = g.gitAt(place);
  const refs = await readRefs(git);
  if (!refs.ok) return `브랜치 목록을 적어 두지 못해 워커를 띄우지 않았다. ${refs.why}`;
  snap.refs = refs.refs;
  if (Object.keys(snap.refs).length === 0) return null;
  snap.bundle = join(to, "refs.bundle");
  const made = await git.run(["bundle", "create", snap.bundle, "--all"]);
  return made.ok ? null : `브랜치의 사본을 만들지 못해 워커를 띄우지 않았다. ${made.why}`;
}

async function clone(g: Ground, from: string, to: string): Promise<boolean> {
  const r = await g.runner.run("cp", ["-cRp", from, to], "read", { own: g.own(), timeoutMs: COPY_MS });
  // 소켓은 복사할 수 없고, 되살릴 것도 아니다.
  return r.ok && (r.code === 0 || r.stderr.trim().split("\n").every((l) => /is a socket/.test(l)));
}

/** 사본에는 있는데 지금은 없는 것. gaps는 견주지 못한 이유, notes는 잃은 것은 아니지만 알릴 것이다. */
export async function findLost(g: Ground, snap: Snap): Promise<{ lost: Lost; gaps: string[]; notes: string[] }> {
  const { dir } = g;
  const [before, after] = await Promise.all([list(snap.copy), list(dir)]);
  const lost: Lost = { files: [], emptied: [], caches: [...before.caches].filter((c) => !after.caches.has(c)), refs: [], git: [] };
  const fresh = new Map<number, string[]>(); // 새로 생긴 파일. 옮긴 것인지 볼 때 쓴다.
  for (const [path, size] of after.files) if (!before.files.has(path) && size > 0) fresh.set(size, [...(fresh.get(size) ?? []), path]);
  for (const [path, size] of before.files) {
    const now = after.files.get(path);
    if (now === undefined) {
      if (!(await movedTo(join(snap.copy, path), (fresh.get(size) ?? []).map((p) => join(dir, p))))) lost.files.push(path);
    } else if (now === 0 && size > 0) lost.emptied.push(path);
  }
  const [gaps, notes]: string[][] = [[], []];
  for (const [n, repo] of (snap.repos ?? []).entries()) {
    const h = await checkRepo(repo, snap.at, g.gitAt(repo.place));
    const main = n === 0 && repo.place.commonDir === g.place?.commonDir;
    // 저장소가 통째로 사라졌으면 그 안의 파일을 하나씩 세지 않는다.
    lost.git!.push(...h.loss);
    if (main) lost.refs = h.refs;
    else lost.git!.push(...h.refs.map((path) => ({ top: repo.place.top, gitDir: repo.place.commonDir, what: "브랜치" as const, path })));
    gaps.push(...(h.loss.length > 0 && h.gaps.length > 0 ? ["저장소가 망가져 있어 브랜치가 모두 남아 있는지는 되돌린 뒤에야 알 수 있다."] : h.gaps));
    notes.push(...h.notes);
  }
  const some = (all: string[]): string => `${all.slice(0, 5).join(", ")}${all.length > 5 ? ` 외 ${all.length - 5}개` : ""}`;
  const runs: string[] = [];
  for (const path of after.files.keys()) if (AUTORUN_FILE.test(path) && (await changed(join(snap.copy, path), join(dir, path)))) runs.push(path);
  if (runs.length > 0) notes.push(`편집기나 다른 에이전트가 그 폴더를 열면 저절로 실행할 수 있는 설정을 만들거나 고쳤다. 열기 전에 내용을 보아야 한다: ${some(runs)}`);
  const repos = await newRepos(snap.copy, dir);
  if (repos.length > 0) notes.push(`git 저장소가 새로 생겼거나 저장소의 설정이 바뀌었다. 그 폴더나 위 폴더에서 git을 쓰면(Orca와 편집기가 상태를 보는 것도) 거기 적힌 명령이 보호 없이 실행될 수 있다. 사용자가 한 것이 아니면 git을 쓰기 전에 그 설정을 보아야 한다: ${some(repos)}`);
  const out: string[] = [];
  for (const path of after.links) {
    const to = await readlink(join(dir, path)).catch(() => null);
    if (to === null || to === (await readlink(join(snap.copy, path)).catch(() => null))) continue;
    const real = realest(resolve(dirname(join(dir, path)), to));
    if (!inside(dir, real) && inside(homedir(), real)) out.push(path);
  }
  if (out.length > 0) notes.push(`작업 폴더 밖의 파일을 가리키는 링크를 만들었다. 이 이름으로 저장하면 밖의 파일이 바뀐다: ${some(out)}`);
  return { lost, gaps, notes };
}

/** 사라지거나 망가진 것만 되돌린다. 온전한 것은 덮어쓰지 않는다. 되돌리지 못한 것을 돌려준다. */
export async function restore(g: Ground, snap: Snap, lost: Lost): Promise<Lost> {
  const left: Lost = { files: [], emptied: [], caches: [], refs: [], git: [] };
  const files: Item[] = [...lost.files.map((p) => ["new", p] as const), ...lost.emptied.map((p) => ["fill", p] as const)].map(([how, p]) => ({ how, from: join(snap.copy, p), to: join(g.dir, p) }));
  const done = await putBack(g, snap, files);
  left.files = lost.files.filter((_, i) => !done[i]);
  left.emptied = lost.emptied.filter((_, i) => !done[lost.files.length + i]);

  const mainRefs = new Set(lost.refs);
  for (const repo of snap.repos ?? []) {
    const main = repo.place.commonDir === g.place?.commonDir;
    const told = new Set((lost.git ?? []).filter((l) => l.gitDir === repo.place.commonDir).map(keyOf));
    if (told.size === 0) continue;
    // 그사이 사용자가 고쳤을 수 있으므로 지금 상태를 다시 보고 고친다. HEAD가 돌아와야 보이는 것이 있어 몇 번 되풀이한다.
    for (let round = 0; ; round++) {
      const h = await checkRepo(repo, snap.at, g.gitAt(repo.place));
      const gone = h.refs.map((path): GitLoss => ({ top: repo.place.top, gitDir: repo.place.commonDir, what: "브랜치", path }));
      const todo = [...h.loss, ...(main ? [] : gone)].filter((l) => round > 0 || told.has(keyOf(l)));
      if (main && round > 0) for (const r of h.refs) mainRefs.add(r);
      if (round === 3 || todo.length === 0) {
        left.git!.push(...todo);
        break;
      }
      const missing = todo.filter((l) => l.what === "브랜치" && !existsSync(join(l.gitDir, l.path)));
      await putBack(g, snap, todo.filter((l) => !missing.includes(l)).map((l): Item => {
        const [from, to] = [join(repo.copy, l.path), join(l.gitDir, l.path)];
        return l.what === "브랜치" ? { how: "write", text: `${repo.refs[l.path]}\n`, to } : { how: l.what === "저장소" ? "tree" : "replace", from, to };
      }));
      for (const l of missing) await fetchRef(g, snap, repo.place, repo.copy, l.path);
    }
  }
  for (const ref of mainRefs) if (!(g.place && snap.bundle !== null && (await fetchRef(g, snap, g.place, snap.bundle, ref)))) left.refs.push(ref);
  return left;
}

/** 살아 있는 워커가 폴더를 링크로 바꾸는 동안에도 새지 않게, 되돌릴 저장소에만 쓸 수 있는 샌드박스에서 git을 부른다. */
async function fetchRef(g: Ground, snap: Snap, place: GitPlace, from: string, ref: string): Promise<boolean> {
  const rules = join(dirname(snap.copy), "fetch.sb");
  writeFileSync(rules, writeOnly({ under: [place.commonDir] }, ["config", "config.worktree", "hooks", "info", "commondir"].map((f) => join(place.commonDir, f))), { mode: 0o600 });
  return (await g.gitAt(place).run(["fetch", ...BUNDLE_FETCH, from, `${ref}:${ref}`], "change", rules)).ok;
}

/** 한 번에 되돌리는 수. 샌드박스의 규칙에 경로를 하나씩 적으므로 너무 길지 않게 끊는다. */
const BATCH = 400;

/** 되돌렸으면 true. 되돌릴 경로에만 쓸 수 있는 별도 프로세스에서 한다. */
async function putBack(g: Ground, snap: Snap, items: Item[]): Promise<boolean[]> {
  const at = dirname(snap.copy);
  const [helper, job, rules] = ["put-back.mts", "job.json", "put-back.sb"].map((f) => join(at, f)) as [string, string, string];
  const done: boolean[] = [];
  if (items.length > 0) copyFileSync(join(import.meta.dirname, "put-back.ts"), helper);
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    const exact = new Set<string>();
    for (const { how, to } of batch) {
      if (how !== "tree") exact.add(to);
      if (how !== "new" && how !== "tree") exact.add(beside(to));
      for (let up = dirname(to); !existsSync(up); up = dirname(up)) exact.add(up);
    }
    writeFileSync(rules, writeOnly({ exact, under: batch.filter((b) => b.how === "tree").map((b) => b.to) }), { mode: 0o600 });
    writeFileSync(job, JSON.stringify(batch), { mode: 0o600 });
    const r = await g.runner.run("node", [helper, job], "change", { own: g.own(), within: rules, timeoutMs: 120_000 });
    let failed: number[] | null = null;
    try {
      if (r.ok && r.code === 0) failed = JSON.parse(r.stdout) as number[];
    } catch {}
    done.push(...batch.map((_, n) => failed !== null && !failed.includes(n)));
  }
  return done;
}

/** 파일과 링크의 경로 → 크기. 링크는 따라가지 않는다. */
async function list(root: string): Promise<{ files: Map<string, number>; caches: Set<string>; links: string[] }> {
  const files = new Map<string, number>();
  const caches = new Set<string>();
  const links: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await readdir(join(root, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const path = rel === "" ? e.name : join(rel, e.name);
      if (e.isDirectory()) {
        if (/^\.git$/i.test(e.name)) continue; // git-health.ts가 따로 본다.
        if (CACHES.has(e.name)) caches.add(path);
        else await walk(path);
      } else if (e.isFile() || e.isSymbolicLink()) {
        const s = await lstat(join(root, path)).catch(() => null);
        if (s) files.set(path, e.isFile() ? s.size : 0);
        if (e.isSymbolicLink()) links.push(path);
      }
    }
  };
  await walk("");
  return { files, caches, links };
}

async function movedTo(from: string, candidates: string[]): Promise<boolean> {
  if (candidates.length === 0) return false;
  const want = await digest(from);
  for (const c of candidates) if ((await digest(c)) === want) return true;
  return false;
}

async function changed(was: string, now: string): Promise<boolean> {
  const a = await digest(was);
  return a === null || a !== (await digest(now));
}

/** 보통 파일만 읽는다. 워커가 그사이 이름 있는 파이프로 바꿔 두면 여는 것만으로 끝없이 기다리게 되므로 기다리지 않고 연다. */
async function digest(path: string): Promise<string | null> {
  try {
    const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await f.stat()).isFile()) return null;
      const hash = createHash("sha256");
      for await (const chunk of f.createReadStream({ autoClose: false })) hash.update(chunk as Buffer);
      return hash.digest("hex");
    } finally {
      await f.close();
    }
  } catch {
    return null;
  }
}

/** 말로 알릴 글. 이름이 많으면 앞의 몇 개만 적는다. */
export function describeLost(l: Lost): string {
  const some = (all: string[]): string => `${all.slice(0, 8).join(", ")}${all.length > 8 ? ` 외 ${all.length - 8}개` : ""}`;
  const folders = new Map<string, number>();
  for (const f of l.files) folders.set(f.split(sep)[0]!, (folders.get(f.split(sep)[0]!) ?? 0) + 1);
  return [
    l.files.length > 0 ? `사라진 파일 ${l.files.length}개: ${some(l.files)}` : "",
    l.files.length > 8 ? `어디에서: ${some([...folders].map(([d, n]) => `${d} ${n}개`))}` : "",
    l.emptied.length > 0 ? `내용이 비워진 파일 ${l.emptied.length}개: ${some(l.emptied)}` : "",
    l.refs.length > 0 ? `사라진 브랜치나 태그 ${l.refs.length}개: ${some(l.refs.map((r) => (r === "refs/stash" ? "stash" : r.replace(/^refs\/(?:heads|tags)\//, ""))))}` : "",
    ...broken(l.git ?? []),
    l.caches.length > 0 ? `다시 만들 수 있는 폴더도 사라짐(되돌리지 않음): ${some(l.caches.map((c) => basename(c)))}` : "",
  ].filter(Boolean).join("\n");
}

function broken(all: GitLoss[]): string[] {
  const repos = Map.groupBy(all, (l) => l.top);
  return [...repos].map(([top, items]) => {
    const kinds = Map.groupBy(items, (l) => (l.what === "저장소" && l.path === "" ? ".git 폴더 전체" : l.what));
    const said = [...kinds].map(([what, some]) => (what === "브랜치" ? `브랜치 ${some.map((l) => l.path.replace(/^refs\/(?:heads|tags)\//, "")).slice(0, 5).join(", ")}` : some.length > 1 ? `${what} ${some.length}개` : what));
    return `git 기록이 사라지거나 망가진 저장소 ${basename(top)}: ${said.join(", ")}`;
  });
}
