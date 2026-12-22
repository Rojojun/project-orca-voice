// Claude가 만든 그림의 HTML에서 허락한 것만 골라 처음부터 다시 쓴다(002-channels 5절 "안전"). 그림에는 워커의 출력이 섞일 수 있다.
// 나쁜 것을 찾아 지우지 않고 아는 것만 남긴다. 그래서 모르는 태그, 속성, 값은 이름을 몰라도 사라진다.
// - 스크립트, 바깥 주소, 링크, 폼, 틀, <style>은 어떤 모양으로도 남지 않는다. 주소가 들어갈 수 있는 속성이 하나도 없다.
// - 색은 화면의 이름(var(--ok) 등)만 남긴다. 밝은 화면에 맞춘 색이 어두운 화면에서 글자를 가리지 않게 한다.

/** 남기는 HTML 태그. 값은 다르게 적을 이름이다. */
const HTML: Record<string, string> = Object.fromEntries([
  ..."div p span b strong i em u s del ins mark small sub sup br hr h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption pre code kbd samp blockquote figure figcaption details summary".split(" ").map((t) => [t, t]),
  ..."section article header footer main nav aside".split(" ").map((t) => [t, "div"]),
  ["h1", "h3"], ["h2", "h3"],
]);
const SVG = new Set("svg g defs marker path rect circle ellipse line polyline polygon text tspan".split(" "));
const SHAPES = new Set("path rect circle ellipse line polyline polygon text tspan".split(" "));
const VOID = new Set(["br", "hr"]);
/** 안의 글까지 버리는 태그. 그 밖의 모르는 태그는 태그만 지우고 글은 남긴다. */
const GONE = new Set("script style iframe frame frameset object embed applet noscript noembed noframes template textarea title xmp plaintext math foreignobject select audio video canvas head desc metadata animate animatetransform animatemotion set".split(" "));

/** 카드의 모양(render.ts)이 아는 이름 */
export const CLASSES = ["ok", "busy", "wait", "bad", "off", "steps", "row", "box", "bars", "big", "dim", "num", "wide", "dash", "strong"] as const;
const CLASS = new Set<string>(CLASSES);

const COLOR = /^(?:var\(--(?:ink|dim|line|code|bg|mark|ok|busy|wait|bad|a|b|c)\)|none|transparent|currentcolor|inherit)$/i;
const PAINT = new Set(["fill", "stroke", "color", "background", "background-color"]);

const NUMBER = /^[-+\d.,%\se]{0,200}(?:px|em|rem)?$/i;
const WORD = /^[a-z][\w -]{0,60}$/i;
const COUNT = /^\d{1,3}$/;
const ATTRS: Record<string, RegExp> = {
  colspan: COUNT, rowspan: COUNT, start: COUNT, scope: /^(?:row|col)$/, open: /^$/, role: /^img$/,
  d: /^[MmLlHhVvCcSsQqTtAaZzEe\d.,+\-\s]*$/, points: /^[-\d.,+e\s]*$/i, viewbox: NUMBER,
  // 공백을 한 곳에서만 읽는다. 두 곳에서 읽을 수 있으면 틀린 값 하나에 데몬이 멈춘다.
  transform: /^\s*(?:(?:translate|scale|rotate|skewX|skewY|matrix)\([-+\d.,\se]*\)[\s,]*)*$/i,
  ...Object.fromEntries("x y x1 y1 x2 y2 cx cy r rx ry dx dy width height refx refy markerwidth markerheight stroke-width stroke-dasharray stroke-opacity fill-opacity opacity font-size textlength".split(" ").map((a) => [a, NUMBER])),
  ...Object.fromEntries("text-anchor dominant-baseline alignment-baseline stroke-linecap stroke-linejoin font-weight font-style preserveaspectratio markerunits fill-rule".split(" ").map((a) => [a, WORD])),
  orient: /^(?:auto(?:-start-reverse)?|-?\d{1,3})$/, id: /^[a-z][\w-]{0,40}$/i,
  "marker-start": /^url\(#[\w-]{1,41}\)$/, "marker-mid": /^url\(#[\w-]{1,41}\)$/, "marker-end": /^url\(#[\w-]{1,41}\)$/,
};
const HTML_ATTRS = new Set(["colspan", "rowspan", "start", "scope", "open"]);

const STYLES = /^(?:(?:min-|max-)?(?:width|height)|(?:margin|padding)(?:-(?:top|right|bottom|left))?|text-align|vertical-align|font-(?:weight|size|style)|white-space|display|flex(?:-(?:wrap|direction|grow|shrink|basis))?|grid-template-columns|grid-column|(?:row-|column-)?gap|align-(?:items|self)|justify-content|border-radius|opacity|stroke-(?:width|dasharray)|text-anchor)$/;
const STYLE_FUNCTIONS = new Set(["var", "calc", "min", "max", "clamp", "repeat", "minmax", "fit-content"]);

/** 따옴표, 역슬래시, 콜론이 든 값은 받지 않으므로 주소나 숨긴 글자가 들어갈 수 없다. */
function styleOf(raw: string): string[] {
  return raw.split(";").flatMap((one) => {
    if (one.length > 200) return [];
    const [, name, value] = /^\s*([a-z-]+)\s*:\s*([\w\s.,%#()+*/-]{1,120}?)\s*(?:!\s*important\s*)?$/i.exec(one) ?? [];
    if (name === undefined || value === undefined) return [];
    const prop = name.toLowerCase();
    if (PAINT.has(prop)) return COLOR.test(value) ? [`${prop}:${value}`] : [];
    if (!STYLES.test(prop) || /\d{5}|(?:^|[\s(,])-[\d.]/.test(value)) return []; // 터무니없이 크거나, 밖으로 밀어내는 값
    return [...value.matchAll(/([\w-]*)\(/g)].every((m) => STYLE_FUNCTIONS.has(m[1]!.toLowerCase())) ? [`${prop}:${value}`] : [];
  });
}

type Paint = Partial<Record<"fill" | "stroke", string>>;
type Open = { /** 닫는 표시가 부를 이름 */ name: string; close: string; svg: boolean; paint: Paint };

const MAX_DEPTH = 40;
const text = (s: string): string => s.replace(/&(?!(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,30});)/gi, "&#38;").replace(/</g, "&#60;").replace(/>/g, "&#62;");

export function sanitize(html: string): string {
  const s = html.replace(/\0/g, "");
  const out: string[] = [];
  const stack: Open[] = [];
  /** 닫는 표시가 더 없는 태그. 다시 찾지 않는다. */
  const endless = new Set<string>();
  const closeTo = (n: number): void => {
    while (stack.length > n) out.push(stack.pop()!.close);
  };
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt !== i) {
      out.push(text(s.slice(i, lt < 0 ? s.length : lt)));
      if (lt < 0) break;
      i = lt;
    }
    if (/^<[!?]/.test(s.slice(i, i + 2))) {
      const comment = s.startsWith("<!--", i);
      const end = s.indexOf(comment ? "-->" : ">", i + 2);
      i = end < 0 ? s.length : end + (comment ? 3 : 1);
      continue;
    }
    const tag = tagAt(s, i);
    if (tag === null) {
      out.push("&#60;");
      i++;
      continue;
    }
    i = tag.end;
    const { name, attrs, closing, empty } = tag;
    if (closing) {
      const at = stack.findLastIndex((o) => o.name === name);
      // 그림 안의 닫는 표시가 그림 밖의 것을 닫지 못한다.
      if (at >= 0 && (name === "svg" || !stack.slice(at + 1).some((o) => o.name === "svg"))) closeTo(at);
      continue;
    }
    if (GONE.has(name)) {
      const close = new RegExp(`</${name}[\\s/>]`, "ig");
      close.lastIndex = i;
      const end = !endless.has(name) && close.exec(s) ? s.indexOf(">", close.lastIndex - 1) : -1;
      if (end >= 0) i = end + 1;
      else if (name === "script" || name === "style") i = s.length;
      else endless.add(name); // 닫히지 않으면 태그만 버린다. 안의 글도 똑같이 고른다.
      continue;
    }
    const svg = stack.at(-1)?.svg ?? false;
    const to = svg || name === "svg" ? (SVG.has(name) ? name : undefined) : Object.hasOwn(HTML, name) ? HTML[name] : undefined;
    if (to === undefined || (stack.length >= MAX_DEPTH && !VOID.has(to))) continue;
    const inSvg = svg || to === "svg";
    const { written, paint } = attributes(to, attrs, inSvg, stack.at(-1)?.paint ?? {});
    const wide = to === "table" && !stack.some((o) => o.name === "table");
    out.push(`${wide ? '<div class="wide">' : ""}<${to}${written}>`);
    if (VOID.has(to)) continue;
    const close = `</${to}>${wide ? "</div>" : ""}`;
    if (empty && inSvg) out.push(close);
    else stack.push({ name, close, svg: inSvg, paint });
  }
  closeTo(0);
  return out.join("");
}

function attributes(tag: string, attrs: [string, string][], svg: boolean, from: Paint): { written: string; paint: Paint } {
  const out: string[] = [];
  const styles: string[] = [];
  const seen = new Set<string>();
  for (const [name, value] of attrs) {
    if (seen.has(name)) continue; // 브라우저처럼 먼저 나온 것만 본다.
    seen.add(name);
    if (name === "style") styles.push(...styleOf(value));
    else if (name === "class") {
      const known = value.split(/\s+/).filter((c) => CLASS.has(c));
      if (known.length > 0) out.push(` class="${known.join(" ")}"`);
    } else if (svg && (name === "fill" || name === "stroke")) styles.unshift(...styleOf(`${name}:${value}`));
    else if (Object.hasOwn(ATTRS, name) && (svg ? !HTML_ATTRS.has(name) : HTML_ATTRS.has(name)) && ATTRS[name]!.test(value)) out.push(` ${name}="${value}"`);
  }
  // 묶음(g)에 준 색은 그 안의 도형에 직접 적는다. 카드의 기본 색이 물려받은 색을 이기기 때문이다.
  const paint: Paint = { ...from };
  for (const key of ["fill", "stroke"] as const) {
    const own = styles.findLast((x) => x.startsWith(`${key}:`))?.slice(key.length + 1);
    if (own !== undefined) paint[key] = own;
    else if (SHAPES.has(tag) && paint[key] !== undefined) styles.push(`${key}:${paint[key]}`);
  }
  if (styles.length > 0) out.push(` style="${styles.join(";")}"`);
  return { written: out.join(""), paint };
}

type Tag = { name: string; attrs: [string, string][]; closing: boolean; empty: boolean; end: number };

/** 브라우저와 같은 규칙으로 태그 하나를 읽는다. 닫히지 않은 태그는 글의 끝까지로 보고 버린다. */
function tagAt(s: string, from: number): Tag | null {
  const head = /<(\/?)([a-z][^\s/>]*)/iy;
  head.lastIndex = from;
  const m = head.exec(s);
  if (!m) return null;
  const tag: Tag = { name: m[2]!.toLowerCase(), attrs: [], closing: m[1] !== "", empty: false, end: s.length };
  const attr = /[\s/]*(?:(>)|([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'][^\s>]*)?))?)/y;
  attr.lastIndex = head.lastIndex;
  for (let a = attr.exec(s); a; a = attr.exec(s)) {
    if (a[1] !== undefined) {
      tag.empty = s[attr.lastIndex - 2] === "/";
      tag.end = attr.lastIndex;
      return tag;
    }
    tag.attrs.push([a[2]!.toLowerCase(), a[3] ?? a[4] ?? a[5] ?? ""]);
  }
  tag.name = "?"; // 끝나지 않았다. 아무것도 남기지 않는다.
  return tag;
}
