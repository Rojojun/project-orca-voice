// Qwen이 잘못 읽는 영어 용어, 파일 이름, 숫자를 소리 나는 대로 바꾼다(docs/voice-options.md 5절의 되인식 결과).
// 합성에만 쓴다. 화면과 기록의 글은 그대로다. speakable()을 거친 한 문장을 받는다.

const WORDS: Record<string, string> = {
  orca: "오르카", worktree: "워크트리", worktrees: "워크트리", claude: "클로드", opus: "오퍼스", sonnet: "소넷", haiku: "하이쿠",
  git: "깃", github: "깃허브", rebase: "리베이스", stash: "스태시", push: "푸시", pull: "풀", request: "리퀘스트", commit: "커밋",
  merge: "머지", branch: "브랜치", main: "메인", master: "마스터", diff: "디프", feature: "피처", checkout: "체크아웃",
  redis: "레디스", kafka: "카프카", consumer: "컨슈머", group: "그룹", sorted: "소티드", set: "셋", nginx: "엔진엑스", docker: "도커",
  node: "노드", python: "파이썬", swift: "스위프트", typescript: "타입스크립트", javascript: "자바스크립트", react: "리액트", java: "자바",
  whisper: "위스퍼", qwen: "큐웬", apple: "애플", mac: "맥", orchestration: "오케스트레이션", inbox: "인박스",
  types: "타입스", type: "타입", config: "컨피그", package: "패키지", readme: "리드미", index: "인덱스", daemon: "데몬", player: "플레이어",
  queue: "큐", session: "세션", server: "서버", client: "클라이언트", test: "테스트", tests: "테스츠", machine: "머신", prompt: "프롬프트",
  login: "로그인", user: "유저", app: "앱", source: "소스", src: "소스", docs: "독스", build: "빌드", run: "런", setup: "셋업", scripts: "스크립츠",
  script: "스크립트", settings: "세팅스", state: "스테이트", speech: "스피치", brain: "브레인", journal: "저널", metrics: "메트릭스",
  conversation: "컨버세이션", log: "로그", error: "에러", idle: "아이들", unload: "언로드", load: "로드", timeout: "타임아웃", max: "맥스",
  min: "민", design: "디자인", progress: "프로그레스", stage: "스테이지", voice: "보이스", token: "토큰", cache: "캐시", hook: "훅",
  webhook: "웹훅", web: "웹", data: "데이터", key: "키", value: "밸류", file: "파일", ok: "오케이", vs: "대",
};

/** 파일의 확장자로 쓰였을 때 */
const EXTENSIONS: Record<string, string> = {
  json: "제이슨", jsonl: "제이슨엘", py: "파이", swift: "스위프트", yml: "야믈", yaml: "야믈", txt: "텍스트", wav: "웨이브", log: "로그",
  lock: "락", java: "자바", app: "앱", toml: "토믈",
};

const LETTERS: Record<string, string> = {
  a: "에이", b: "비", c: "씨", d: "디", e: "이", f: "에프", g: "지", h: "에이치", i: "아이", j: "제이", k: "케이", l: "엘", m: "엠",
  n: "엔", o: "오", p: "피", q: "큐", r: "알", s: "에스", t: "티", u: "유", v: "브이", w: "더블유", x: "엑스", y: "와이", z: "제트",
};
const UNITS: Record<string, string> = { ms: "밀리초", kb: "킬로바이트", mb: "메가바이트", gb: "기가바이트", tb: "테라바이트", hz: "헤르츠", khz: "킬로헤르츠" };

const ONES = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"];
const TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"];

const spell = (s: string): string => [...s.toLowerCase()].map((c) => LETTERS[c] ?? c).join("");

/** 1~99를 "한, 두, 스무"로 */
function native(n: number): string {
  if (n === 20) return "스무";
  return TENS[Math.floor(n / 10)]! + ONES[n % 10]!;
}

function word(w: string): string {
  const known = WORDS[w.toLowerCase()];
  if (known !== undefined) return known;
  if (/^[A-Z]{2,5}$/.test(w)) return spell(w); // API, HTML
  // idleUnloadMs, idle_unload_ms: 아는 낱말로만 이루어졌거나 짧은 약어가 섞인 이름만 나눠 읽는다.
  const parts = w.split(/_|-|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
  if (parts.length > 1) return parts.map(word).join(" ");
  return w.length <= 2 && !/^[aeiou]?[aeiou]$/i.test(w) ? spell(w) : w;
}

function fileName(name: string, ext: string): string {
  const base = name.split(/[._-]/).map((p) => (/^[A-Za-z]+$/.test(p) ? word(p) : p)).join(" ");
  return `${base} ${EXTENSIONS[ext.toLowerCase()] ?? spell(ext)}`;
}

/** 12345678 → "1234만 5678" */
function bigNumber(digits: string): string {
  const n = Number(digits);
  if (n >= 1e12) return digits;
  const [eok, man, rest] = [Math.floor(n / 1e8), Math.floor(n / 1e4) % 1e4, n % 1e4];
  return [eok > 0 ? `${eok}억` : "", man > 0 ? `${man}만` : "", rest > 0 ? String(rest) : ""].filter(Boolean).join(" ");
}

export function spoken(text: string): string {
  return text
    .replace(/(?<=[A-Za-z])\/(?=[A-Za-z])/g, " ") // feature/login
    .replace(/(?<![\w.])([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*)\.([A-Za-z]{2,5})(?![\w.]*\w)/g, (_, name: string, ext: string) => fileName(name, ext))
    .replace(/(?<![\w.])(\d{1,3}(?:,\d{3})+|\d{5,})(?![\w.]*\d)/g, (n) => bigNumber(n.replaceAll(",", "")))
    .replace(/(?<![\d.,])(\d{1,2})\s?번째/g, (_, n: string) => (n === "1" ? "첫 번째" : Number(n) > 0 ? `${native(Number(n))} 번째` : `${n}번째`))
    .replace(/(?<![\d.,])(\d{1,2})\s?(개|명|가지|군데|곳|시간|마리)(?![가-힣]*월)/g, (all, n: string, unit: string) =>
      Number(n) >= 1 && Number(n) <= 20 ? `${native(Number(n))} ${unit}` : all)
    .replace(/(\d)\s?(ms|[kmgt]b|k?hz)(?![A-Za-z])/gi, (_, d: string, u: string) => `${d}${UNITS[u.toLowerCase()]}`)
    .replace(/(?<![A-Za-z])[A-Za-z][A-Za-z_-]*[A-Za-z](?![A-Za-z])|(?<![A-Za-z])[B-HJ-Z](?![A-Za-z])/g, word)
    .replace(/\s+/g, " ")
    .trim();
}
