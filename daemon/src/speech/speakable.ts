// 화면용 글을 듣기 좋은 글로 바꾼다(설계 4절). 문장 분할기가 낸 조각 하나를 받는다.
// 읽을 것이 없으면 빈 문자열을 돌려준다. 코드 블록과 표는 읽지 않는다. 그것을 화면에 더하고 안내하는 일은 channel.ts와 output.ts가 한다.

/** 실제 답변을 앱에서 재생한 기록(24문장, 1010자, Yuna)에서 구한 글자당 시간. scripts/latency-report.ts로 다시 잴 수 있다. */
export const MS_PER_CHAR = 132;

export function estimateSpeechMs(text: string): number {
  return text.length * MS_PER_CHAR;
}

export function speakable(raw: string): string {
  const s = raw.replace(/^[ \t]*```[\s\S]*?(?:\n[ \t]*```[ \t]*$|(?![\s\S]))/gm, "");
  return replaceTables(s)
    .split("\n")
    .map(speakLine)
    .filter((l) => l !== "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function replaceTables(s: string): string {
  return s.replace(/(?:^[ \t]*\|.*(?:\n|$))+/gm, "\n");
}

function speakLine(line: string): string {
  let s = line.trim();
  if (/^([-*_])(?:\s*\1){2,}$/.test(s)) return ""; // 가로줄
  s = s
    .replace(/^(?:>\s*)+/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  // 백틱 안이 경로 하나면 공백이 있어도 통째로 경로다.
  s = s.replace(/`([^`]+)`/g, (_, code: string) => (/^(?:~|\.{1,2})?\//.test(code) ? baseName(code) : code));
  s = s.replace(/`/g, "");
  s = s.replace(/https?:\/\/(?:www\.)?([^\s/:?#)\]"'<>]+)[^\s)\]"'<>가-힣]*/gi, (whole, host: string) => {
    const tail = /[.,!?]+$/.exec(whole)?.[0] ?? "";
    return host.replace(/[.,!?]+$/, "") + tail;
  });
  s = s.replace(PATH, (whole) => (isPath(whole) ? baseName(whole) : whole));
  s = s.replace(HASH, (h) => (/\d/.test(h) && /[a-f]/.test(h) ? h.slice(0, 4) : h));
  return s
    .replace(/\*\*|~~/g, "")
    .replace(/(?<![\p{L}\p{N}_])__(\S(?:.*?\S)?)__(?![\p{N}_a-zA-Z])/gu, "$1")
    .replace(/\*(\S(?:[^*]*\S)?)\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])_(\S(?:[^_]*\S)?)_(?![\p{N}_a-zA-Z])/gu, "$1")
    .trim();
}

const PATH = /(?<![\p{L}\p{N}_./~@-])(?:~|\.{1,2})?\/?[\p{L}\p{N}_.@+-]+(?:\/[\p{L}\p{N}_.@+-]+)+\/?/gu;
const HASH = /(?<![\w./-])[0-9a-f]{7,40}(?![\w/-]|\.\w)/g;

/** "읽기/쓰기/실행", "2026/12/22", "feature/login"은 경로가 아니다. */
function isPath(s: string): boolean {
  return /^(?:~|\.{1,2})?\//.test(s) || /\/[^/]*[^/.]\.[a-zA-Z][a-zA-Z0-9]*[.가-힣]*$/.test(s);
}

function baseName(p: string): string {
  return p.replace(/\/+$/, "").split("/").at(-1) || p;
}
