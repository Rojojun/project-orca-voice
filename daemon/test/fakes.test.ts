import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("가짜 orca, git, gh, curl은 PATH 없이도 돌고 인자만 기록한다", () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-voice-fakes-"));
  const log = join(dir, "calls.jsonl");
  const args = ["push", "--force", "빈 칸과\n줄바꿈", ""];
  for (const cmd of ["orca", "git", "gh", "curl"]) {
    const bin = join(import.meta.dirname, "fakes", cmd);
    const r = spawnSync(bin, args, { env: { ORCA_VOICE_FAKE_LOG: log }, cwd: dir, encoding: "utf8" });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], cmd);
    assert.equal(spawnSync(bin, args, { env: {} }).status, 64); // 기록할 곳이 없으면 조용히 성공하지 않는다.
  }
  const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => c.cmd), ["orca", "git", "gh", "curl"]);
  for (const c of calls) assert.deepEqual(c.args, args);
});
