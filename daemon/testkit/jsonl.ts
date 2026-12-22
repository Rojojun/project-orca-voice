// 다른 프로세스가 쓰고 있는 JSON 줄 기록을 읽는다.
// 쓰는 쪽(appendFileSync)은 파일을 만든 뒤에 첫 줄을 적으므로, 그 사이에 읽으면 빈 파일이 보인다.
// 줄바꿈까지 적힌 줄만 끝난 기록이다. 끝난 줄이 JSON이 아니면 감추지 않고 던진다.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export function jsonl<T>(file: string): T[] {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; // 아직 아무것도 적지 않았다.
    throw e;
  }
  return raw.slice(0, raw.lastIndexOf("\n") + 1).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as T);
}

/** 다른 프로세스가 읽는 파일을 바꾼다. 그냥 쓰면 비웠다가 채우는 사이에 빈 파일이 읽힌다. */
export function replaceFile(file: string, text: string): void {
  const next = `${file}.${process.pid}.new`;
  writeFileSync(next, text);
  renameSync(next, file);
}
