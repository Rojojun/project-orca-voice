import assert from "node:assert/strict";
import { test } from "node:test";
import { spoken } from "../src/speech/qwen_text.ts";

test("영어 용어, 파일 이름, 숫자를 소리 나는 대로 바꾼다", () => {
  const cases: [string, string][] = [
    ["types.ts의 41번째 줄", "타입스 티에스의 마흔한 번째 줄"],
    ["Claude가 worktree를 만들고 Redis를 봐요.", "클로드가 워크트리를 만들고 레디스를 봐요."],
    ["config.json, README.md", "컨피그 제이슨, 리드미 엠디"],
    ["feature/login 브랜치에 push", "피처 로그인 브랜치에 푸시"],
    ["오류 3개, 20명, 253개", "오류 세 개, 스무 명, 253개"],
    ["1800000과 12,345,678", "180만과 1234만 5678"],
    ["2.5GB, 200ms", "2.5기가바이트, 200밀리초"],
    ["버전은 0.3.355이고, 2026년 12월 22일에", "버전은 0.3.355이고, 2026년 12월 22일에"],
    ["12개월, 502 오류, 1.5초", "12개월, 502 오류, 1.5초"],
    ["API와 HTML", "에이피아이와 에이치티엠엘"],
    ["그냥 한국어 문장이에요.", "그냥 한국어 문장이에요."],
  ];
  for (const [from, to] of cases) assert.equal(spoken(from), to);
});
