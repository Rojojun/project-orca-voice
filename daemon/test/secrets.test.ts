// 비밀을 읽지도 보내지도 않는지(SoT A12). 여기의 키는 모두 지어낸 것이다(AWS의 둘은 그 회사 문서의 예시다).
// 저장소의 비밀 검사가 진짜로 알지 않게, 통째로 적으면 걸릴 모양은 실행할 때 이어 붙인다.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BRAIN_TOOLS, Brain } from "../src/brain/session.ts";
import { readsSecret, secretIn } from "../src/policy/secrets.ts";
import { FILE_NOTE } from "../src/tools/untrusted.ts";
import { FakeApi } from "../testkit/fake-api.ts";
import type { Call } from "../testkit/fake-api.ts";
import { CLAUDE } from "../testkit/guarded.ts";
import { newDir } from "../testkit/stt/tools.ts";

const mix = "aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0zA3bC6dE9f";

test("키와 토큰, 비밀번호 모양을 알아본다", () => {
  for (const s of [
    `AWS는 AKIA${"ABCDEFGH12345678"} 이야`, `ghp_${mix.slice(0, 36)}`, `github_pat_${mix}`, `sk-ant-api03-${mix}`, `OPENAI_API_KEY=sk-proj-${mix}`, `sk_live_${mix.slice(0, 24)}`, `AIza${mix.slice(0, 35)}`,
    `${"xo" + "xb"}-123456789012-${mix.slice(0, 20)}`, `npm_${mix.slice(0, 36)}`, `glpat-${mix.slice(0, 20)}`, `${["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0"].join(".")}.${mix}`, `-----BEGIN OPENSSH ${"PRIVATE"} KEY-----\nabc`,
    `postgres://admin:${"s3cretpw"}@db.internal:5432/app`, 'password: "hunter2abc4"', "DB_PASSWORD=Tr0ub4dor&3x", "비밀번호는 qwer1234asdf 로 해 줘", "토큰: 9f8e7d6c5b4a3210", `이 값을 넣어 ${mix}`, `ghp_\u200b${mix.slice(0, 36)}`,
    `shpat_${"0a1b2c3d4e5f6789".repeat(2)}`, `dop_v1_${"0a1b2c3d4e5f6789".repeat(4)}`, ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/"), "키는 Zk3+aP9xQ/7LmNc2RtVb8YwEuHs5JgDf1oKiX4Tz 이야", "3f".repeat(32), `서명 키는 ${"9a7c".repeat(16)} 로 해`,
    `Authorization: Basic ${Buffer.from("admin:letmein").toString("base64")}`, "DB_PASSWORD=correcthorsebattery", "export JWT_SECRET='onlylettershere'", "DB_PASSWORD = correcthorsebattery 로 바꿔", "PASSWORD=correcthorse",
    "AKIA IOSF ODNN 7EXA MPLE 를 써", `g h p _ ${[...mix.slice(0, 36)].join(" ")}`, `sk_live_ ${mix.slice(0, 8)} ${mix.slice(8, 16)} ${mix.slice(16, 24)}`, `SG.${mix.slice(0, 22)}.${mix}`, `whsec_${mix.slice(0, 32)}`, `lin_api_${mix}`, `glsa_${mix.slice(0, 32)}_ab12`,
    `https://hooks.slack.com/${"services"}/T0AB/B0CD/abcdefghijkl`, `123456789:AA${mix.slice(0, 33)}`, `AccountKey=${mix}==`, `hvs.${mix}`, `${"pypi-"}AgEIcHlwaS5vcmc${mix}`,
  ]) assert.notEqual(secretIn(s), null, s);
});

test("평범한 지시는 막지 않는다", () => {
  for (const s of [
    "로그인 버그를 고치고 테스트도 추가해 줘.", "비밀번호 재설정 화면에서 토큰이 만료되면 안내를 띄워.", "토큰은 refreshToken으로 이름을 바꿔.", "API 키는 환경 변수 OPENAI_API_KEY에서 읽게 해.", "password: string 타입을 추가해.",
    "비밀번호는 8자 이상 20자 이하로 검사해.", "토큰 만료 시간을 3600초에서 7200초로 바꿔.", "커밋 3f2a9c1d4e5b6a7f8091a2b3c4d5e6f708192a3b 이후를 봐.", "토큰은 sha256으로 해시해.", "id는 550e8400-e29b-41d4-a716-446655440000 이야.",
    "`src/main/java/com/example/auth/JwtTokenProviderV2Test.java` 파일을 고쳐.", "https://example.com/docs/v2/auth?page=3#token 문서를 참고해.", "shouldReturnUnauthorizedWhenTokenIsExpiredForUserV2 시험을 고쳐.", "redis://localhost:6379 로 연결해.",
    "secret key를 설정에서 읽도록 바꿔.", "token = getToken(user1, 30)으로 바꿔.", "포트는 3000, 비밀번호 필드는 password_hash 컬럼이야.", "sk-로 시작하는 키를 검사하는 코드를 넣어.", "인증 토큰을 Authorization 헤더에 넣어.",
    `이미지는 sha256:${"3f".repeat(32)} 로 고정해.`, `체크섬은 ${"3f".repeat(32)} 이어야 해.`, "Basic authentication 대신 Bearer를 써.", "Authorization: Basic 헤더를 검사해.", "DB_PASSWORD=$DB_PASSWORD 로 넘겨.", "DB_PASSWORD=your-password-here 처럼 적어 둬.", "JWT_SECRET=<비밀>을 문서에 적어.",
    "API_TOKEN=process.env.API_TOKEN 으로 바꿔.", "src/main/java/com/example/auth/JwtTokenV2 를 고쳐.", "src/main/java/com/shop/OrderServiceImpl1 를 봐.", "components/HeaderNavigationMenuItemList2 를 나눠.", "use the sk- prefix for all of the test keys in 2024 and 2025 please", "PASSWORD_MIN_LENGTH=12 로 해.",
    "SECRET_KEY 환경 변수가 없으면 시작하지 마.", "password=newPassword 로 비교하는 코드를 고쳐.", "토큰 이름은 ACCESS_TOKEN_COOKIE_NAME으로 해.", "pk_ 접두사와 sk_ 접두사를 구분해.", "npm run build 와 npm test 를 돌려.",
  ]) assert.equal(secretIn(s), null, s);
});

const dir = realpathSync(newDir("secrets"));
const work = join(dir, "work");
for (const d of [work, join(work, "sub"), join(dir, ".ssh"), join(work, "src/credentials")]) mkdirSync(d, { recursive: true });
const SECRET = "SECRETVALUE";
for (const f of ["work/.env", "work/sub/.env.production", "work/server.pem", ".ssh/id_ed25519", ".ssh/config"]) writeFileSync(join(dir, f), `needle ${SECRET}\n`);
for (const f of ["work/a.ts", "work/environment.ts", "work/src/credentials/form.ts", "work/env.md", "work/.env.example", "work/sub/.env.sample"]) writeFileSync(join(dir, f), "needle OPENVALUE\n");
mkdirSync(join(work, "secrets"));
for (const f of ["terraform.tfvars", ".env~", "prod.env.bak", "secrets/prod.json", ".env.examples", ".env.exam", ".env.e", ".env.Stage", ".dev.vars", "key.p8"]) writeFileSync(join(work, f), `needle ${SECRET}\n`);
symlinkSync(join(work, ".env"), join(work, "설정.txt"));
symlinkSync(join(dir, ".ssh"), join(work, "열쇠"));

test("비밀 파일은 링크를 거치거나, 대소문자를 바꾸거나, 무늬에 넣어도 알아본다", () => {
  const no = (input: Record<string, unknown>): void => assert.equal(readsSecret(input, work, dir), true, JSON.stringify(input));
  const ok = (input: Record<string, unknown>): void => assert.equal(readsSecret(input, work, dir), false, JSON.stringify(input));
  for (const p of [".env", "./sub/../.env", ".ENV", "sub/.env.production", "설정.txt", "열쇠/config", "~/.ssh/config", "~/.SSH/id_ed25519", "~/.aws/credentials", "~/.gnupg/x", "~/Library/Keychains/login.keychain-db", "server.pem", "없는/.env", "~/.netrc", "~/.npmrc",
    "~/.codex/auth.json", "~/.vault-token", "~/.my.cnf", "~/.s3cfg", "terraform.tfvars", "terraform.tfstate", "terraform.tfstate.backup", ".dev.vars", ".env~", "prod.env.bak", "app-firebase-adminsdk-x1.json", "AuthKey_1.p8", "kubeconfig", "keystore.properties", "secrets/prod.json", "secrets/prod/db.yaml",
    ".env.example.local", ".env.examples", ".env.exam", ".env.s", ".env.prod", "~/.m2/settings.xml", "~/.gradle/gradle.properties", "~/.zsh_history", "~/.config/op/config"]) no({ file_path: p.startsWith("~") ? p : join(work, p) });
  for (const p of [".env", "설정.txt", "열쇠", "~/.ssh"]) no({ pattern: "needle", path: p, output_mode: "content" });
  for (const g of [".env", "**/.env*", "{a.ts,.env}", "*.pem"]) no({ pattern: "needle", glob: g, output_mode: "content" });
  for (const p of ["**/.env", "~/.ssh/*", "열쇠/*", join(work, "열쇠/**"), "{a,.env}"]) no({ pattern: p });
  for (const p of ["a.ts", "environment.ts", "env.md", "src/credentials/form.ts", "없는 파일.ts", ".env.example", ".env.sample", ".ENV.Example", "sub/.env.template", "src/secrets/index.ts", "secrets.ts", "locales/ko/auth.json", "gradle.properties", "tokens.json", "history.ts"]) ok({ file_path: join(work, p) });
  for (const i of [{ pattern: "\\.env|~/.ssh", output_mode: "content" }, { pattern: "**/*.ts" }, { pattern: "needle", glob: "*.ts", output_mode: "content" }, { pattern: "x", path: work, output_mode: "content" }]) ok(i);
});

test("실제 claude에서도 비밀 파일의 내용이 음성 Claude에게 가지 않고, 다른 파일은 읽히며 표시가 붙는다", async () => {
  const read = (p: string): Call => ({ tool: "Read", input: { file_path: join(work, p) } }) as Call;
  const grep = (more: object): Call => ({ tool: "Grep", input: { pattern: "needle", path: work, output_mode: "content", ...more } }) as Call;
  const calls = [read(".env"), read("설정.txt"), read("열쇠/config"), read("sub/.env.production"), read(".Env"), grep({}), grep({ glob: ".env" }), grep({ glob: "*nv*" }), grep({ path: join(work, "설정.txt") }), grep({ path: join(work, "열쇠") }), grep({ path: dir }), grep({ pattern: SECRET }), read(".env.examples"), read("secrets/prod.json"), read(".env.example"), read("a.ts")];
  const api = new FakeApi(calls);
  const url = await api.start();
  const { promise, resolve: finish } = Promise.withResolvers<string>();
  const data = newDir("secrets-brain");
  const brain = new Brain({
    claude: CLAUDE, model: "claude-opus-5-6", effort: "low", systemPrompt: "시험", dataDir: data, log: () => {},
    env: { HOME: dir, PATH: process.env.PATH, USER: process.env.USER, TMPDIR: process.env.TMPDIR, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "sk-fake" },
    on: { text: () => {}, blockEnd: () => {}, tool: () => {}, done: () => finish("done"), failed: (_, why) => finish(why), session: () => {}, dead: finish },
  });
  await brain.start();
  brain.send("t1", "시험");
  assert.equal(await promise, "done");
  brain.dispose();
  api.stop();
  assert.equal(api.outcomes.length, calls.length);
  const shown = api.outcomes.map((o) => `${JSON.stringify(o.call.input)} → ${o.text.slice(0, 200)}`).join("\n");
  assert.ok(!api.seen.replaceAll(`"pattern":"${SECRET}"`, "").includes(SECRET), shown);
  assert.match(api.outcomes[5]!.text, /OPENVALUE/, shown);
  for (const f of [".env.example", ".env.sample"]) assert.ok(api.outcomes[5]!.text.includes(f), `${f}은 견본이라 보인다\n${shown}`);
  for (const i of [-1, -2]) assert.match(api.outcomes.at(i)!.text, /OPENVALUE/);
  assert.ok(api.seen.includes(FILE_NOTE), "파일 표시가 모델에게 간다");
  assert.deepEqual(api.tools.filter((n) => !BRAIN_TOOLS.includes(n) && n !== "DeferredToolPlaceholder"), []); // 뒤의 것은 claude가 늘 넣는 빈 자리다.
});
