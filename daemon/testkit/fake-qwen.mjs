#!/opt/homebrew/bin/node
// 가짜 qwen_worker. 인자는 python과 같다(-I -B <워커> <모델> <목록> <목소리>). 목소리 목록(voices.json)은 읽지 않는다. 모델 자리의 JSON 파일이 동작을 정하고 한 일을 .log에 적는다.
// warmMs가 있으면 처음 쓰는 목소리마다 그만큼 데운다.
// { failStart, speed: 만드는 속도, loadMs, hangLoad, partMs: 조각마다 걸리는 시간, audioMs: 조각의 길이 }
// 글의 낱말도 동작을 정한다: "죽어" 도중에 죽음, "먹통" 답하지 않음, "오류", "두 조각" 두 번에 나눠 보냄, "반쪽" 첫 조각 뒤 오류
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const [model, , voice] = process.argv.slice(5);
const plan = JSON.parse(readFileSync(model, "utf8"));
const log = (o) => appendFileSync(`${model}.log`, JSON.stringify(o) + "\n");
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const cancelled = new Set();
const jobs = [];
let wake = () => {};

log({ start: process.pid, voice });
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  log(m);
  if (m.t === "cancel") cancelled.add(m.id);
  else if (m.t === "say") jobs.push(m);
  wake();
}).on("close", () => process.exit(0));

function wav(path, ms) {
  const n = Math.round((24000 * ms) / 1000);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24);
  b.writeUInt32LE(48000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), 44 + i * 2);
  writeFileSync(path, b);
}

if (plan.failStart) {
  send({ t: "fatal", message: "가짜 적재 실패" });
  process.exit(1);
}
if (plan.hangLoad) await new Promise(() => {});
await sleep(plan.loadMs ?? 0);
send({ t: "ready", ms: 1, mem: [1, 2] });
const warmed = new Set([voice]);
while (true) {
  const job = jobs.shift();
  if (!job) {
    await new Promise((r) => (wake = r));
    continue;
  }
  if (plan.warmMs && !warmed.has(job.voice)) {
    warmed.add(job.voice);
    send({ t: "warming" });
    await sleep(plan.warmMs);
    send({ t: "warmed", ms: plan.warmMs });
  }
  if (job.text.includes("먹통")) await new Promise(() => {});
  const parts = /두 조각|반쪽/.test(job.text) ? 2 : 1;
  let end = { t: "done", id: job.id, ms: 100, audioMs: 100 * (plan.speed ?? 2), onsetMs: 1, mem: [1, 2] };
  for (let n = 0; n < parts; n++) {
    for (const until = performance.now() + (plan.partMs ?? 0); performance.now() < until && !cancelled.has(job.id); ) await sleep(2);
    if (job.text.includes("죽어")) process.exit(3);
    if (job.text.includes("오류") || (n === 1 && job.text.includes("반쪽"))) {
      end = { t: "error", id: job.id, message: "가짜 오류" };
      break;
    }
    if (cancelled.has(job.id)) {
      end = { t: "cancelled", id: job.id };
      break;
    }
    const path = join(job.dir, `qwen-${process.pid}-${job.id}-${n}.wav`);
    wav(path, plan.audioMs ?? 100);
    send({ t: "part", id: job.id, wav: path });
  }
  send(end);
}
