// 사본을 제자리에 되돌리는 별도 프로세스. 데몬이 sandbox-exec로 감싸, 적어 준 경로에만 쓸 수 있게 하고 띄운다(worker/snapshot.ts).
// 살아 있는 워커가 그사이 폴더를 링크로 바꿔도, 풀린 경로가 다르므로 샌드박스가 막는다. 확인하고 쓰는 것만으로는 막지 못한다.
// 데몬의 폴더에 복사해서 쓰므로 node의 기본 모듈만 불러온다.
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export type Item =
  /** 없을 때만 만든다. */
  | { how: "new"; from: string; to: string }
  /** 비어 있을 때만 채운다. */
  | { how: "fill"; from: string; to: string }
  /** 망가진 git 파일을 바꾼다. */
  | { how: "replace"; from: string; to: string }
  /** 사라진 폴더를 통째로 */
  | { how: "tree"; from: string; to: string }
  /** 망가진 브랜치 파일에 커밋을 적는다. */
  | { how: "write"; text: string; to: string };

/** 옆에 만들어 이름을 바꾼다. 그 이름이 링크로 바뀌어 있어도 링크 너머를 고치지 않는다. */
export const beside = (to: string): string => `${to}.ov-new`;

function put(i: Item): void {
  const now = lstatSync(i.to, { throwIfNoEntry: false });
  if (i.how === "new" || i.how === "tree" ? now !== undefined : i.how === "fill" && !(now?.isFile() && now.size === 0)) throw new Error("그 자리에 다른 것이 있음");
  if (!existsSync(dirname(i.to))) mkdirSync(dirname(i.to), { recursive: true });
  if (i.how === "tree") return cpSync(i.from, i.to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE });
  if (i.how !== "write" && lstatSync(i.from).isSymbolicLink()) return symlinkSync(readlinkSync(i.from), i.to);
  if (i.how === "new") return copyFileSync(i.from, i.to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  rmSync(beside(i.to), { force: true });
  if (i.how === "write") writeFileSync(beside(i.to), i.text, { flag: "wx" });
  else copyFileSync(i.from, beside(i.to), constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  renameSync(beside(i.to), i.to);
}

function main(job: string): void {
  const failed: number[] = [];
  for (const [n, item] of (JSON.parse(readFileSync(job, "utf8")) as Item[]).entries()) {
    try {
      put(item);
    } catch {
      failed.push(n);
    }
  }
  console.log(JSON.stringify(failed));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main(process.argv[2]!);
