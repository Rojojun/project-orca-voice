// 비밀을 다루는 규칙 두 가지(SoT A12). 음성 Claude가 읽지 못하는 파일과, 워커에게 보내지 않는 글이다.
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

// ---- 파일 ----

/** 어디에 있든 이 경로와 그 안은 읽지 않는다. */
const PATHS = [
  ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".azure", ".oci", ".okta", ".password-store", ".terraform.d", ".supabase", ".huggingface", ".fly",
  ".config/gcloud", ".config/gh", ".config/hub", ".config/op", ".config/rclone", ".cache/huggingface/token", ".codex/auth.json", ".m2/settings.xml", ".m2/settings-security.xml", ".gradle/gradle.properties",
  "Library/Keychains", "Library/Application Support/orca", "Library/Application Support/com.vercel.cli",
  // 코드가 든 secrets 폴더(secrets/index.ts)는 읽을 수 있어야 한다.
  ...["json", "yml", "yaml", "toml", "ini", "conf", "txt", "properties", "env"].map((e) => `secrets/**/*.${e}`),
];
const FILES = [
  ".env", ".env-*", ".env_*", "*.env", "*.env~", "*.env.bak*", "*.env.backup*", "*.env.old*", "*.env.orig", "*.env.save", "*.env.local", ".envrc", ".dev.vars", ".dev.vars.*",
  ".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".my.cnf", ".mylogin.cnf", ".s3cfg", ".boto", ".dockercfg", ".htpasswd", ".git-credentials", ".claude.json", ".credentials.json", ".vault-token", ".sentryclirc", "rclone.conf",
  "credentials", "credentials.*", "client_secret*.json", "service-account*.json", "service_account*.json", "*firebase-adminsdk*.json", "token.json",
  "secret.json", "secret.yml", "secret.yaml", "secrets.json", "secrets.yml", "secrets.yaml", "secrets.toml", ".secrets", ".secrets.*", "*-secret.yml", "*-secret.yaml", "*-secret.properties", "*-secrets.yml", "*-secrets.yaml", "*-secrets.properties",
  "*.tfvars", "*.tfvars.json", "*.tfstate", "*.tfstate.*", ".terraformrc", "kubeconfig", "kubeconfig.*", "*.kubeconfig", "keystore.properties", "key.properties", "signing.properties",
  "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", "*.pem", "*.key", "*.p8", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.ppk", "*.kdbx", "*.ovpn", "*.keychain", "*.keychain-db",
  ".bash_history", ".zsh_history", ".python_history", ".node_repl_history", ".psql_history", ".mysql_history", ".rediscli_history",
];
/** .env.으로 시작하지만 비밀이 아니라 견본인 것 */
const SAMPLES = ["example", "sample", "template"];

const escape = (s: string): string => s.replace(/[.+^$()|[\]{}\\]/g, "\\$&").replaceAll("**/", "\0").replaceAll("*", "[^/]*").replaceAll("\0", "(?:.*/)?");
const FILE = new RegExp(`^(?:${FILES.map(escape).join("|")}|\\.env\\.(?!(?:${SAMPLES.join("|")})$).*)$`, "i");
const PATH = new RegExp(`/(?:${PATHS.map(escape).join("|")})(?:/|$)`, "i"); // 이 맥의 파일 이름은 대소문자를 가리지 않는다.

/** claude의 거부 규칙. Grep이 폴더를 훑을 때 그 안의 비밀 파일을 빼는 것은 이것뿐이다. */
export function secretRules(): string[] {
  const any = (s: string): string => s.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
  return [...[...FILES, ...PATHS].map(any), ...except(SAMPLES).map((r) => any(".env.") + r)].flatMap((f) => [`Read(//**/${f})`, `Read(//**/${f}/**)`]);
}

/** 거부 규칙에는 예외도, [^a] 같은 부정도 적을 수 없다(claude 2.1.355는 부정을 그 글자 자체로 읽는다). words가 아닌 모든 이름을 무늬로 풀어 적는다. */
function except(words: string[]): string[] {
  const out: string[] = [];
  const both = (c: string): string => c.toLowerCase() + c.toUpperCase();
  for (const p of new Set(words.flatMap((w) => [...w].map((_, i) => w.slice(0, i))))) {
    const typed = [...p].map((c) => `[${both(c)}]`).join("");
    const next = new Set(words.filter((w) => w.startsWith(p)).map((w) => w[p.length]!));
    const rest = [..."abcdefghijklmnopqrstuvwxyz"].filter((c) => !next.has(c)).map(both).join("");
    out.push(`${typed}[0-9${rest}_.~+@#%=, \u0080-\uffff-]*`, ...(p === "" ? [] : [typed]));
  }
  return [...out, ...words.map((w) => `${[...w].map((c) => `[${both(c)}]`).join("")}?*`)];
}

function named(path: string): boolean {
  return FILE.test(basename(path)) || PATH.test(path);
}

/** 링크를 모두 푼 경로. 끝부분이 없는 파일이면 있는 데까지만 푼다. */
export function realest(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(realest(up), basename(path));
  }
}

/** Read, Grep, Glob의 인자가 비밀 파일을 가리키는가 */
export function readsSecret(input: Record<string, unknown>, cwd: string, home: string): boolean {
  const full = (p: string): string => resolve(cwd, p === "~" || p.startsWith("~/") ? join(home, p.slice(1)) : p);
  const text = (k: string): string | null => (typeof input[k] === "string" ? input[k] : null);
  const base = full(text("file_path") ?? text("path") ?? ".");
  const paths = [base];
  for (const k of ["glob", ...("file_path" in input || "output_mode" in input ? [] : ["pattern"])]) {
    const p = text(k);
    if (p === null) continue;
    // {a,b}는 하나씩 풀어 본다. 별표 앞까지의 폴더는 링크일 수 있으므로 따로 푼다.
    for (const one of braces(p)) {
      const whole = full(one.startsWith("/") || one.startsWith("~") ? one : join(base, one));
      paths.push(whole, whole.split(sep).slice(0, Math.max(1, whole.split(sep).findIndex((s) => /[*?[]/.test(s)))).join(sep) || sep);
    }
  }
  return paths.some((p) => named(p) || named(p.replace(/[*?]+$/, "")) || named(realest(p)));
}

function braces(p: string): string[] {
  const m = /^(.*?)\{([^{}]*)\}(.*)$/s.exec(p);
  return m ? m[2]!.split(",").slice(0, 50).flatMap((x) => braces(m[1]! + x + m[3]!)) : [p];
}

/** 끊어진 링크인가 */
export function isDangling(path: string): boolean {
  return (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false) && realest(path) === join(realest(dirname(path)), basename(path));
}

// ---- 글 ----

/** 접두사가 정해진 키. 띄어 쓴 것도 이것으로 찾는다. */
const PREFIXED: [what: string, shape: RegExp][] = [
  ["AWS 키", /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/],
  ["GitHub 토큰", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,})/],
  ["GitLab 토큰", /\bgl(?:pat|dt|rt|ptt|soat)-[\w-]{18,}/],
  ["API 키", /\b(?:sk|pk|rk)[-_](?:ant|proj|live|test|or|svcacct)[-_][\w-]{12,}|\bsk-[A-Za-z0-9]{20,}|\bwhsec_[A-Za-z0-9+/=]{20,}|\b(?:gsk|xai|pplx|r8|fw|nvapi|lin_api|lin_oauth|ntn|figd|sbp|sntrys|glsa|glc|dckr_pat|dckr_oat|sq0(?:atp|csp|idp)|shp(?:at|ss|ca|pa)|do[opr]_v1|NRAK|ATATT3|PMAK|pypi|rubygems|xapp|hvs|hvb|dp\.(?:pt|st|ct|sa)|dapi|EAACEdEose0cBA|AGE-SECRET-KEY-1)[-_.]?[\w.-]{20,}/],
  ["Google 키", /\bAIza[\w-]{30,}|\bya29\.[\w-]{20,}|\bGOCSPX-[\w-]{20,}/],
  ["Slack 토큰", /\bxox[abeoprs]-[\w-]{10,}/],
  ["SendGrid 키", /\bSG\.[\w-]{16,}\.[\w-]{16,}/],
  ["npm 토큰", /\bnpm_[A-Za-z0-9]{30,}/],
  ["Hugging Face 토큰", /\bhf_[A-Za-z0-9]{30,}/],
];
const SHAPES: [what: string, shape: RegExp][] = [
  ...PREFIXED,
  ["개인 키", /-----BEGIN [A-Z ]*PRIVATE KEY/],
  ["로그인 토큰", /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\./],
  ["Slack 주소", /hooks\.slack\.com\/(?:services|workflows)\/\w+\/\w+/],
  ["Discord 주소", /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/],
  ["Telegram 토큰", /\b\d{8,10}:AA[\w-]{32,}/],
  ["Azure 키", /\b(?:AccountKey|SharedAccessKey)=[A-Za-z0-9+/]{30,}/i],
  ["비밀번호가 든 주소", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]{3,}@/i],
];
/** 환경 변수처럼 적은 비밀. 값에 숫자가 없어도 비밀이다. */
const ASSIGNED = /\b[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?)[A-Z0-9_]*\s*=\s*["']?([\x21-\x7e]{8,})|\b(?:PASSWORD|PASSWD|SECRET|TOKEN)=["']?([\x21-\x7e]{8,})/g;
/** 값이 아니라 값이 있는 곳이나 자리 표시 */
const STAND_IN = /^(?:[$<{(%*]|your|my[-_]|change|replace|example|sample|placeholder|dummy|xxx|\.\.\.|process\.env|os\.|env\.|import\.|config\.|settings\.)|[()<>{}]|^(.)\1+$/i;
const NAMED = /(?:pass(?:word|wd|phrase)?|secret|token|credential|api[ _-]?key|access[ _-]?key|bearer|비밀\s*번호|비번|암호|토큰|시크릿|인증\s*키|(?:api|에이피아이|접근)\s*키)["']?\s*(?:은|는|이|가|을|를|:|=|as|is)?\s*["'`]?((?![A-Z_]*_[A-Z_]+=\S{0,7}(?:\s|$))[\x21-\x7e]{8,})/gi;
/** 비밀이 아닌데 숫자가 들어가는 낱말 */
const PLAIN = /sha-?(?:1|256|384|512)|md5|base(?:32|58|62|64)|utf-?8|oauth-?2|hs256|rs256|es256|aes-?(?:128|256)|bcrypt|argon2|http2|v\d+/gi;

/** 글에 키나 토큰 모양이 있으면 그 종류. 값은 돌려주지 않는다. */
export function secretIn(text: string): string | null {
  const s = text.normalize("NFKC").replace(/[^\P{C}\n\t]/gu, "");
  for (const [what, shape] of SHAPES) if (shape.test(s)) return what;
  for (const [, value] of s.matchAll(NAMED)) if (looksRandom(value!.replace(PLAIN, ""), 8, 2)) return "비밀번호나 토큰";
  for (const [, a, b] of s.matchAll(ASSIGNED)) if (!STAND_IN.test(a ?? b!)) return "비밀번호나 토큰";
  for (const [, value] of s.matchAll(/\bBasic\s+([A-Za-z0-9+/]{8,}={0,2})/gi)) if (/^[\x20-\x7e]+:[\x20-\x7e]+$/.test(Buffer.from(value!, "base64").toString("latin1"))) return "로그인 정보";
  // 이름표 없이 적힌 긴 임의 글자. 커밋 해시와 UUID는 대문자가 없어 걸리지 않는다.
  for (const w of s.split(/[^A-Za-z0-9_+=-]+/)) {
    if (w.length >= 32 && /[a-z]/.test(w) && /[A-Z]/.test(w) && (w.match(/\d+/g)?.length ?? 0) >= 3) return "토큰처럼 보이는 긴 글자";
  }
  // AWS의 비밀 키는 이름표 없이도 꼭 40자이고 "/"와 "+"가 든다. 경로나 이름은 소문자가 길게 이어지는 것으로 가린다.
  for (const [w] of s.matchAll(/(?<![A-Za-z0-9/+=_.-])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=_.-])/g)) {
    const words = (w.match(/[a-z]{4,}/g) ?? []).join("").length;
    if (/[a-z]/.test(w) && /[A-Z]/.test(w) && /[0-9/+]/.test(w) && words <= 9) return "토큰처럼 보이는 긴 글자";
  }
  // 32바이트 키를 16진수로 적은 것. 파일이나 이미지의 해시라고 적혀 있으면 비밀이 아니다.
  for (const m of s.matchAll(/(?<![0-9a-zA-Z])[0-9a-f]{64}(?![0-9a-zA-Z])/gi)) {
    if (!/(?:sha-?\d*|hash|digest|checksum|integrity|해시|다이제스트|체크섬|지문)\S{0,3}[\s:=@"'`]*$/i.test(s.slice(Math.max(0, m.index - 24), m.index))) return "토큰처럼 보이는 긴 글자";
  }
  return spaced(s) ? "띄어 쓴 키" : null;
}

/** 한두 글자나 몇 글자씩 띄어 쓴 키. 띄어쓰기를 없애면 보통 글도 이어지므로, 접두사가 있고 숫자가 넉넉히 섞인 것만 본다. */
function spaced(s: string): boolean {
  for (const [run] of s.matchAll(/[\x21-\x7e]+(?:[ \t]+[\x21-\x7e]+)+/g)) {
    const words = run.split(/[ \t]+/);
    for (let i = 0; i < words.length; i++) {
      // 보통 낱말이 여럿 이어지면 글이다.
      const piece = words.slice(i, i + 60);
      const joined = piece.join("");
      for (const [, shape] of PREFIXED) {
        const m = shape.exec(joined);
        if (m?.index !== 0) continue;
        let [used, plain] = [0, 0];
        for (const w of piece) {
          if (used >= m[0].length) break;
          used += w.length;
          if (/^[a-z]{3,}[.,?!]?$/i.test(w) && w !== w.toUpperCase()) plain++;
        }
        if (plain < 3 && ((m[0].match(/\d/g)?.length ?? 0) >= 5 || /^A[KS]IA/.test(m[0]))) return true;
      }
    }
  }
  return false;
}

function looksRandom(v: string, min: number, digits: number): boolean {
  const core = v.replace(/["'`.,;)]+$/, "");
  return core.length >= min && /[A-Za-z]/.test(core) && (core.match(/\d/g)?.length ?? 0) >= digits && !/^(?:https?:\/)?\/|^\$|[(){}<>]/.test(core);
}
