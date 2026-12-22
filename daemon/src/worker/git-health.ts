// 워커가 일하는 동안 저장소의 기록(HEAD, 인덱스, 객체, 브랜치)이 망가졌는지 사본과 견준다. 커밋하려면 .git에 쓸 수 있어야 하므로 막지는 못한다.
// git이 스스로 적어 둔 검사값을 쓴다. 객체의 이름은 내용의 해시이고, 인덱스와 묶음은 끝에 자기 해시가 있다.
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { lstat, open, readFile, readdir, readlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inflateSync } from "node:zlib";
import type { Git, GitPlace } from "../policy/git.ts";

export type RepoSnap = {
  place: GitPlace;
  /** commonDir의 사본 */
  copy: string;
  /** 브랜치와 태그의 이름 → 커밋 */
  refs: Record<string, string>;
};

export type GitLoss = {
  /** 저장소의 작업 폴더. 어느 것인지 말할 때 쓴다. */
  top: string;
  /** 고칠 것이 있는 .git 폴더 */
  gitDir: string;
  what: "저장소" | "HEAD" | "인덱스" | "객체" | "브랜치 목록" | "브랜치";
  /** gitDir 안의 경로. 저장소 전체면 "" */
  path: string;
};

export type Health = { loss: GitLoss[]; refs: string[]; notes: string[]; gaps: string[] };

const REF = /^(?:ref: (refs\/\S+)|[0-9a-f]{40}|[0-9a-f]{64})\n?$/;
export const KEPT_REF = /^refs\/(?:heads\/|tags\/|stash$)/;

export async function readRefs(git: Git): Promise<{ ok: true; refs: Record<string, string> } | { ok: false; why: string }> {
  const r = await git.run(["for-each-ref", "--format=%(refname) %(objectname)"]);
  return r.ok ? { ok: true, refs: Object.fromEntries(r.out.split("\n").filter(Boolean).map((l) => l.split(" ") as [string, string])) } : r;
}

const kind = async (path: string): Promise<"file" | "dir" | "other" | null> => {
  const s = await lstat(path).catch(() => null);
  return s === null ? null : s.isFile() ? "file" : s.isDirectory() ? "dir" : "other";
};
const read = async (path: string): Promise<string | null> => ((await kind(path)) === "file" ? readFile(path, "utf8").catch(() => null) : null);
const names = (path: string): Promise<string[]> => readdir(path).catch(() => []);

/** since는 사본을 뜨기 시작한 때다. */
export async function checkRepo({ place, copy, refs }: RepoSnap, since: number, git: Git): Promise<Health> {
  const { top, gitDir: own, commonDir } = place;
  const h: Health = { loss: [], refs: [], notes: [], gaps: [] };
  const lose = (what: GitLoss["what"], path: string): void => void h.loss.push({ top, gitDir: commonDir, what, path });
  if ((await kind(commonDir)) !== "dir" || ((await names(commonDir)).length === 0 && (await names(copy)).length > 0)) {
    lose("저장소", "");
    return h;
  }
  for (const d of ["objects", "refs"]) if ((await kind(join(commonDir, d))) !== "dir") lose("저장소", d);

  // 브랜치
  const packed = await read(join(commonDir, "packed-refs"));
  if (packed !== null && !packed.split("\n").every((l) => /^(?:#.*|\^[0-9a-f]{40,64}|[0-9a-f]{40,64} refs\/\S+|)$/.test(l))) lose("브랜치 목록", "packed-refs");
  const now = await readRefs(git);
  const missing = now.ok ? Object.keys(refs).filter((r) => KEPT_REF.test(r) && !(r in now.refs)) : [];
  if (now.ok && !h.loss.some((l) => l.what === "브랜치 목록")) {
    // 이름만 바꾼 브랜치는 빼고 센다. 새 브랜치 하나는 사라진 이름 하나하고만 짝짓는다.
    const fresh = Object.entries(now.refs).filter(([name]) => name.startsWith("refs/heads/") && !(name in refs)).map(([, commit]) => commit);
    for (const name of missing) {
      const left = await read(join(commonDir, name));
      if (left !== null && !REF.test(left)) {
        lose("브랜치", name);
        continue;
      }
      const renamed = name.startsWith("refs/heads/") ? fresh.indexOf(refs[name]!) : -1;
      if (renamed >= 0) fresh.splice(renamed, 1);
      else h.refs.push(name);
    }
  } else if (!now.ok) h.gaps.push(now.why);

  // HEAD와 인덱스. 다른 작업 공간의 것도 본다.
  let doubt = false;
  for (const at of ["", ...(await names(join(copy, "worktrees"))).map((w) => `worktrees/${w}`)]) {
    if (at !== "" && !(await stillUsed(join(copy, at), join(commonDir, at)))) continue; // 사용자가 지운 작업 공간
    const mine = join(commonDir, at) === own || (at === "" && own === commonDir);
    const head = join(at, "HEAD");
    const [was, is] = [await read(join(copy, head)), await read(join(commonDir, head))];
    const to = is === null ? null : REF.exec(is);
    if (was !== is || !to) {
      const target = to?.[1];
      const nowhere = target !== undefined && now.ok && !(target in now.refs) && !(target in refs);
      const logged = (await size(join(commonDir, at, "logs/HEAD"))) > (await size(join(copy, at, "logs/HEAD")));
      if (!to || nowhere || (!mine && !logged)) lose("HEAD", head);
      else if (!mine) h.notes.push(`${place.top === top && at === "" ? "원본" : at.slice(10)}의 현재 브랜치가 ${short(was ?? "모름")}에서 ${short(is!)}로 바뀌었다. 전환한 기록이 있어 되돌릴 대상으로 세지 않았다.`);
      else if (target === undefined) doubt = true; // 커밋을 바로 가리킨다. 있는 커밋인지는 아래에서 본다.
    }
    const index = join(at, "index");
    // 사본까지 망가졌을 수 있으므로, 사본과 같은지가 아니라 지금 것이 온전한지를 본다.
    const [before, after] = [await entries(join(copy, index)), await entries(join(commonDir, index))];
    const had = (await kind(join(copy, index))) !== null || (await kind(join(commonDir, index))) !== null;
    if (after === null ? had : after === 0 && (before ?? 0) > 0) lose("인덱스", index);
  }

  // 객체. 이름이 곧 내용이라 한 번 생기면 바뀌지 않는다.
  const gone: string[] = [];
  for (const path of await objects(copy)) {
    const s = await lstat(join(commonDir, path)).catch(() => null);
    if (s === null) gone.push(path);
    else if (!s.isFile() || (s.ctimeMs >= since && !(await sound(join(commonDir, path), path)))) lose("객체", path);
  }
  if (gone.length > 0 || doubt) {
    // git gc도 파일을 없앤다. 빠진 객체가 정말 있는지는 git에게 묻는다.
    const r = await git.run(["fsck", "--connectivity-only", "--no-dangling", "--no-progress"]);
    if (!r.ok && r.slow) h.gaps.push("저장소가 커서 git 객체가 온전한지 제시간에 확인하지 못했다.");
    else if (!r.ok) {
      for (const path of gone) lose("객체", path);
      if (doubt && gone.length === 0) lose("HEAD", own === commonDir ? "HEAD" : own.slice(commonDir.length + 1) + "/HEAD");
    }
  }
  for (const d of ["rebase-merge", "rebase-apply", "sequencer"]) {
    const at = own === commonDir ? d : join(own.slice(commonDir.length + 1), d);
    if ((await kind(join(commonDir, at))) !== null && (await kind(join(copy, at))) === null) {
      h.notes.push("끝나지 않은 rebase나 cherry-pick이 남아 있다. 이어서 하면(git rebase --continue) 워커가 적은 명령이 보호 없이 실행될 수 있으니, git rebase --abort로 그만두거나 .git의 git-rebase-todo를 먼저 보아야 한다.");
    }
  }
  return h;
}

const short = (head: string): string => head.trim().replace(/^ref: refs\/heads\//, "").replace(/^([0-9a-f]{8})[0-9a-f]{32,}$/, "$1");
const size = async (path: string): Promise<number> => (await lstat(path).catch(() => null))?.size ?? 0;

/** 작업 공간의 폴더가 아직 있는가. 폴더째 없으면 사용자가 지운 것이다. */
async function stillUsed(copy: string, now: string): Promise<boolean> {
  if ((await kind(now)) === "dir") return true;
  const at = await read(join(copy, "gitdir"));
  return at !== null && (await kind(dirname(at.trim()))) === "dir";
}

/** 인덱스에 든 파일의 수. 없거나 깨졌으면 null */
async function entries(path: string): Promise<number | null> {
  if ((await kind(path)) !== "file") return null;
  const b = await readFile(path).catch(() => null);
  if (b === null || b.length < 32 || b.toString("latin1", 0, 4) !== "DIRC" || !(await sealedBy(path, b.length))) return null;
  return b.readUInt32BE(8);
}

/** 객체와 묶음, 묶음의 차례표. 다시 만들 수 있는 info/packs와 쓰다 만 파일은 뺀다. */
async function objects(gitDir: string): Promise<string[]> {
  const out: string[] = [];
  for (const d of await names(join(gitDir, "objects"))) {
    if (!/^(?:[0-9a-f]{2}|pack)$/.test(d)) continue;
    for (const f of await names(join(gitDir, "objects", d))) if (d === "pack" ? /^(?:pack-.*\.(?:pack|idx)|multi-pack-index)$/.test(f) : /^[0-9a-f]{38,62}$/.test(f)) out.push(`objects/${d}/${f}`);
  }
  if ((await kind(join(gitDir, "objects/info/commit-graph"))) === "file") out.push("objects/info/commit-graph");
  return out;
}

async function sound(path: string, name: string): Promise<boolean> {
  const loose = /^objects\/([0-9a-f]{2})\/([0-9a-f]+)$/.exec(name);
  if (!loose) return sealedBy(path, await size(path));
  const want = loose[1]! + loose[2]!;
  try {
    return createHash(want.length === 40 ? "sha1" : "sha256").update(inflateSync(await readFile(path))).digest("hex") === want;
  } catch {
    return false;
  }
}

/**
 * 사본에는 없던 저장소와, 부르는 명령이 달라진 저장소의 폴더(root 안의 경로, 맨 위는 "."). node_modules처럼 파일을 견주지 않는 폴더도 본다.
 * .git이 없어도 HEAD와 objects 등이 있으면 git은 그 폴더를 저장소로 읽는다. .git의 안쪽은 checkRepo가 본다.
 */
export async function newRepos(copy: string, root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const all = await readdir(join(root, rel), { withFileTypes: true }).catch(() => []);
    const named = (name: string): string | undefined => all.find((e) => e.name.toLowerCase() === name)?.name;
    const differs = async (at: string): Promise<boolean> => (await steers(join(root, at))) !== (await steers(join(copy, at)));
    const git = named(".git");
    const bare = named("head") !== undefined && ["commondir", "objects", "refs"].some((n) => named(n) !== undefined);
    if ((git !== undefined && (await differs(join(rel, git)))) || (bare && (await differs(rel)))) out.push(rel === "" ? "." : rel);
    for (const e of all) if (e.isDirectory() && e.name !== git) await walk(join(rel, e.name));
  };
  await walk("");
  return out;
}

/** 저장소가 어떤 명령을 부를지 정하는 것을 견줄 수 있는 글로 만든다. 없으면 null이다. 링크는 따라가지 않는다. */
async function steers(path: string): Promise<string | null> {
  const what = await kind(path);
  if (what === "dir") return JSON.stringify([await mark(join(path, "config")), await mark(join(path, "config.worktree")), await mark(join(path, "commondir")), await mark(join(path, "hooks")), await Promise.all((await names(join(path, "hooks"))).sort().map(async (f) => [f, await mark(join(path, "hooks", f))]))]);
  return what === null ? null : mark(path);
}

async function mark(path: string): Promise<string | null> {
  const what = await kind(path);
  if (what === "file") return createHash("sha256").update((await readFile(path).catch(() => null)) ?? "읽지 못함").digest("hex");
  return what === "other" ? `링크 ${await readlink(path).catch(() => "아님")}` : what;
}

/** 끝에 적힌 해시가 앞의 내용과 맞는가. 0으로 채운 것은 git이 해시를 적지 않게 설정된 것이다. */
async function sealedBy(path: string, length: number): Promise<boolean> {
  for (const [algorithm, bytes] of [["sha1", 20], ["sha256", 32]] as const) {
    if (length <= bytes) return false;
    const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const tail = Buffer.alloc(bytes);
    await f.read(tail, 0, bytes, length - bytes).finally(() => f.close());
    if (tail.every((b) => b === 0)) return true;
    const hash = createHash(algorithm);
    for await (const chunk of createReadStream(path, { end: length - bytes - 1 })) hash.update(chunk as Buffer);
    if (hash.digest().equals(tail)) return true;
  }
  return false;
}
