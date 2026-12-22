// 시험이 쓰는 기록 읽기의 시험. 여기가 틀리면 다른 시험이 가끔 실패한다.
import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { jsonl, replaceFile } from "../testkit/jsonl.ts";
import { newDir } from "../testkit/stt/tools.ts";

test("쓰는 도중의 기록: 아직 없거나 빈 파일은 기록이 없는 것이고, 끝나지 않은 줄은 세지 않는다", () => {
  const file = join(newDir("jsonl"), "a.log");
  assert.deepEqual(jsonl(file), []);
  writeFileSync(file, ""); // 파일을 만들고 첫 줄을 적기 전
  assert.deepEqual(jsonl(file), []);
  appendFileSync(file, '{"start":1}\n{"requ');
  assert.deepEqual(jsonl(file), [{ start: 1 }]);
  appendFileSync(file, 'est":2}\n');
  assert.deepEqual(jsonl(file), [{ start: 1 }, { request: 2 }]);
});

test("다 쓴 줄이 깨졌으면 감추지 않는다", () => {
  const file = join(newDir("jsonl"), "a.log");
  writeFileSync(file, '{"start":1}\n깨진 줄\n');
  assert.throws(() => jsonl(file), SyntaxError);
  replaceFile(file, '{"start":2}\n');
  assert.deepEqual(jsonl(file), [{ start: 2 }]);
});
