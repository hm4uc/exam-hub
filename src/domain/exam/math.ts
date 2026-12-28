// Công thức trong đề Word → "văn bản xen LaTeX trong \( … \)".
//  - ommlToLatex(xml): Equation gốc của Word (OMML, <m:oMath>) → LaTeX.
//  - tidyTex(tex) / joinTypedMath(text): sửa cách viết tắt ("->", "√(…)", "u_n", "x^2") lúc hiển thị, không đổi văn bản đang lưu.
//  - prettifyPlainMath(text): công thức gõ bằng chữ ("π/6", "√3", "sin²x", "<=") → bọc cụm biểu thức thành \( … \).
// Chạy được cả trên trình duyệt (Web Worker) lẫn server: không dùng DOMParser.

const SYM: Record<string, string> = {
  'π': '\\pi ', 'α': '\\alpha ', 'β': '\\beta ', 'γ': '\\gamma ', 'δ': '\\delta ', 'Δ': '\\Delta ', 'θ': '\\theta ',
  'φ': '\\varphi ', 'ω': '\\omega ', 'λ': '\\lambda ', 'μ': '\\mu ', 'σ': '\\sigma ', 'ε': '\\varepsilon ', 'Ω': '\\Omega ',
  '∞': '\\infty ', '≤': '\\le ', '≥': '\\ge ', '≠': '\\ne ', '±': '\\pm ', '∓': '\\mp ', '×': '\\times ', '·': '\\cdot ',
  '÷': '\\div ', '∈': '\\in ', '∉': '\\notin ', '⊂': '\\subset ', '⊄': '\\not\\subset ', '∪': '\\cup ', '∩': '\\cap ',
  '∅': '\\varnothing ', 'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', '→': '\\to ',
  '⇒': '\\Rightarrow ', '⇔': '\\Leftrightarrow ', '°': '^\\circ ', '∠': '\\angle ', '⊥': '\\perp ', '∥': '\\parallel ',
  '≈': '\\approx ', '−': '-', '…': '\\ldots ', '∀': '\\forall ', '∃': '\\exists ', '∑': '\\sum ', '∫': '\\int ',
  '∏': '\\prod ', '△': '\\triangle ', '′': "'", '{': '\\{', '}': '\\}', '%': '\\%', '#': '\\#', '$': '\\$', '&': '',
  '_': '\\_', '\\': '\\backslash ', '~': '\\sim ',
};
const SUP: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-', 'ⁿ': 'n' };
const SUB: Record<string, string> = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', 'ₙ': 'n' };
const FUNCS = ['arcsin', 'arccos', 'arctan', 'sin', 'cos', 'tan', 'cot', 'log', 'ln', 'lim', 'max', 'min', 'exp'];

export function charsToTex(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; ) {
    const fn = FUNCS.find((f) => s.startsWith(f, i) && !/[A-Za-z]/.test(s[i + f.length] || ''));
    if (fn && !/[A-Za-z]/.test(s[i - 1] || '')) { out += `\\${fn} `; i += fn.length; continue; }
    const ch = s[i];
    if (SUP[ch]) { let t = ''; while (SUP[s[i]]) t += SUP[s[i++]]; out += `^{${t}}`; continue; }
    if (SUB[ch]) { let t = ''; while (SUB[s[i]]) t += SUB[s[i++]]; out += `_{${t}}`; continue; }
    // "x^2", "u_10", "x^(n+1)", "C_td" gõ bằng chữ
    if ((ch === '^' || ch === '_') && i > 0) {
      const g = scriptArg(s, i + 1);
      if (g) { out += ch + (HOLE.test(g.inner) ? g.inner : `{${/^\p{L}{2,}$/u.test(g.inner) ? `\\text{${g.inner}}` : charsToTex(g.inner)}}`); i = g.end; continue; }
    }
    if (ch === '√') {
      const g = sqrtArg(s, i + 1);
      if (g) { out += `\\sqrt{${charsToTex(g.inner)}}`; i = g.end; continue; }
    }
    out += SYM[ch] ?? ch;
    i++;
  }
  return out;
}

/* ---------------- OMML → LaTeX ---------------- */

interface XNode { name: string; attrs: Record<string, string>; children: XNode[]; text?: string }

export const decodeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
   .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
   .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');

function parseXml(xml: string): XNode {
  const root: XNode = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  for (const m of xml.matchAll(/<(\/?)([\w:]+)((?:\s+[\w:]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (m[5] != null) { top.children.push({ name: '#text', attrs: {}, children: [], text: decodeXml(m[5]) }); continue; }
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    const attrs: Record<string, string> = {};
    for (const a of m[3].matchAll(/([\w:]+)="([^"]*)"/g)) attrs[a[1]] = decodeXml(a[2]);
    const node: XNode = { name: m[2], attrs, children: [] };
    top.children.push(node);
    if (!m[4]) stack.push(node);
  }
  return root;
}
const kid = (n: XNode | undefined, name: string) => n?.children.find((c) => c.name === name);
const kids = (n: XNode, name: string) => n.children.filter((c) => c.name === name);
const prop = (n: XNode, prName: string, key: string): string | undefined => {
  const k = kid(kid(n, prName), key);
  return k ? (k.attrs['m:val'] ?? '') : undefined;
};
const textOf = (n: XNode | undefined): string => (!n ? '' : n.name === '#text' ? (n.text ?? '') : n.children.map(textOf).join(''));

const DELIM: Record<string, string> = { '(': '(', ')': ')', '[': '[', ']': ']', '{': '\\{', '}': '\\}', '|': '|', '‖': '\\|', '⟨': '\\langle', '⟩': '\\rangle', '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil', '': '.' };
const NARY: Record<string, string> = { '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '⋃': '\\bigcup', '⋂': '\\bigcap' };
const ACC: Record<string, string> = { '̂': '\\hat', '⃗': '\\vec', '̅': '\\overline', '¯': '\\overline', '̃': '\\tilde', '̇': '\\dot', '̈': '\\ddot', '̌': '\\check', '⃖': '\\overleftarrow', '̀': '\\grave', '́': '\\acute' };
const on = (v: string | undefined) => v === '1' || v === 'on' || v === 'true';

function om(n: XNode): string {
  const e = (name: string) => { const c = kid(n, name); return c ? om(c) : ''; };
  switch (n.name) {
    case '#text': return '';
    case 'm:oMathPara': return kids(n, 'm:oMath').map(om).join('\\\\ ');
    case 'm:r': {
      const t = textOf(kid(n, 'm:t'));
      const rpr = kid(n, 'm:rPr');
      if (rpr && kid(rpr, 'm:nor') && /[^\x00-\x7F]|\s/.test(t) && !/^[\s\dπ√²³=+\-×·:;,.()]*$/.test(t)) return `\\text{${t.replace(/[{}\\]/g, '')}}`;
      return charsToTex(t);
    }
    case 'm:f': {
      const type = prop(n, 'm:fPr', 'm:type');
      const a = e('m:num'), b = e('m:den');
      if (type === 'lin') return `{${a}}/{${b}}`;
      if (type === 'noBar') return `\\genfrac{}{}{0pt}{}{${a}}{${b}}`;
      return `\\frac{${a}}{${b}}`;
    }
    case 'm:sSup': return `{${e('m:e')}}^{${e('m:sup')}}`;
    case 'm:sSub': return `{${e('m:e')}}_{${e('m:sub')}}`;
    case 'm:sSubSup': return `{${e('m:e')}}_{${e('m:sub')}}^{${e('m:sup')}}`;
    case 'm:sPre': return `{}_{${e('m:sub')}}^{${e('m:sup')}}{${e('m:e')}}`;
    case 'm:rad': {
      const deg = e('m:deg');
      return on(prop(n, 'm:radPr', 'm:degHide')) || !deg ? `\\sqrt{${e('m:e')}}` : `\\sqrt[${deg}]{${e('m:e')}}`;
    }
    case 'm:d': {
      const beg = prop(n, 'm:dPr', 'm:begChr'), end = prop(n, 'm:dPr', 'm:endChr'), sep = prop(n, 'm:dPr', 'm:sepChr');
      const b = DELIM[beg ?? '('] ?? beg, c = DELIM[end ?? ')'] ?? end;
      const inner = kids(n, 'm:e').map(om).join(sep === undefined ? '|' : (SYM[sep] ?? sep));
      return `\\left${b} ${inner} \\right${c}`;
    }
    case 'm:nary': {
      const chr = prop(n, 'm:naryPr', 'm:chr') ?? '∫';
      const sub = on(prop(n, 'm:naryPr', 'm:subHide')) ? '' : e('m:sub');
      const sup = on(prop(n, 'm:naryPr', 'm:supHide')) ? '' : e('m:sup');
      return `${NARY[chr] ?? chr}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}{${e('m:e')}}`;
    }
    case 'm:func': return `${e('m:fName').trim()} {${e('m:e')}}`;
    case 'm:limLow': {
      const base = e('m:e').trim();
      return /^\\lim$|^lim$/.test(base) ? `\\lim_{${e('m:lim')}}` : `\\underset{${e('m:lim')}}{${base}}`;
    }
    case 'm:limUpp': return `\\overset{${e('m:lim')}}{${e('m:e')}}`;
    case 'm:acc': {
      const chr = prop(n, 'm:accPr', 'm:chr') ?? '̂';
      const base = e('m:e');
      const cmd = ACC[chr] ?? '\\hat';
      const wide = textOf(kid(n, 'm:e')).length > 1;
      if (cmd === '\\vec' && wide) return `\\overrightarrow{${base}}`;
      if (cmd === '\\hat' && wide) return `\\widehat{${base}}`;
      return `${cmd}{${base}}`;
    }
    case 'm:bar': return prop(n, 'm:barPr', 'm:pos') === 'bot' ? `\\underline{${e('m:e')}}` : `\\overline{${e('m:e')}}`;
    case 'm:groupChr': return prop(n, 'm:groupChrPr', 'm:pos') === 'top' ? `\\overbrace{${e('m:e')}}` : `\\underbrace{${e('m:e')}}`;
    case 'm:m': return `\\begin{matrix}${kids(n, 'm:mr').map((r) => kids(r, 'm:e').map(om).join(' & ')).join(' \\\\ ')}\\end{matrix}`;
    case 'm:eqArr': return `\\begin{array}{l}${kids(n, 'm:e').map(om).join(' \\\\ ')}\\end{array}`;
    default: return n.children.filter((c) => !/Pr$/.test(c.name)).map(om).join('');
  }
}

export function ommlToLatex(xml: string): string {
  return om(parseXml(xml)).replace(/\s+/g, ' ').trim();
}

/* ---------------- Công thức gõ bằng chữ ---------------- */

// Công thức \( … \) có sẵn nằm giữa một biểu thức gõ dở ("u_\(1 = 2\)") được thay tạm bằng một ký tự vùng riêng.
const HOLE = /[\uE000-\uEFFF]/;
const ATOM = /[0-9A-Za-zπα-ωΔΩ√²³¹⁰⁴-⁹ⁿ₀-₉ₙ.,'^_]/;
const isLetter = (ch: string | undefined) => !!ch && /\p{L}/u.test(ch);
// Chữ của một "từ" (Latin/tiếng Việt), không tính chữ Hy Lạp như π.
const isWordLetter = (ch: string | undefined) => !!ch && /\p{L}/u.test(ch) && !/[α-ωΑ-Ω]/.test(ch);
// Ngoặc tròn và vuông tính chung vì nửa khoảng viết "[1; 2)".
const balanced = (s: string) => { let d = 0; for (const c of s) { if (c === '(' || c === '[') d++; if ((c === ')' || c === ']') && --d < 0) return false; } return d === 0; };

function balancedBack(s: string, close: number) { let d = 0; for (let i = close; i >= 0; i--) { if (s[i] === ')') d++; else if (s[i] === '(' && --d === 0) return i; } return -1; }
function balancedFwd(s: string, open: number, a = '(', b = ')') { let d = 0; for (let i = open; i < s.length; i++) { if (s[i] === a) d++; else if (s[i] === b && --d === 0) return i; } return -1; }

/** Số mũ / chỉ số đứng sau "^" hoặc "_": nhóm ngoặc, số (có dấu), một chữ, hoặc tên ngắn như "td". */
function scriptArg(s: string, i: number) {
  if (s[i] === '(' || s[i] === '{') { const j = balancedFwd(s, i, s[i], s[i] === '(' ? ')' : '}'); return j > i + 1 ? { inner: s.slice(i + 1, j), end: j + 1 } : null; }
  const g = s.slice(i).match(/^(?:[+-]?\d+|[+-]?[A-Za-zα-ωπ∞](?![A-Za-z])|\p{L}{2,5}(?!\p{L})|[\uE000-\uEFFF])/u);
  return g ? { inner: g[0], end: i + g[0].length } : null;
}

function sqrtArg(s: string, i: number) {
  if (s[i] === '(') { const j = balancedFwd(s, i); return j > 0 ? { inner: s.slice(i + 1, j), end: j + 1 } : null; }
  const m = s.slice(i).match(/^(\d+(?:[.,]\d+)?|[A-Za-z])/);
  return m ? { inner: m[1], end: i + m[1].length } : null;
}

// Toán hạng của "/": nhóm ngoặc, hoặc chuỗi ký tự toán có tối đa 1 chữ Latin (không bắt "cm/s", "km/h").
function atomOk(run: string, before: string | undefined, after: string | undefined) {
  if (!run) return false;
  if ((run.match(/[A-Za-z]/g) || []).length > 1) return false;
  if (/^[.,']|[.,]$/.test(run)) return false;
  return !isLetter(before) && !isLetter(after);
}
function leftOperand(s: string, slash: number) {
  let i = slash - 1;
  if (s[i] === ' ') i--;
  if (s[i] === ')') {
    const last = balancedBack(s, i);
    let o = last;
    while (o > 0 && s[o - 1] === ')') o = balancedBack(s, o - 1); // (x - 2)(x - 4)/…
    if (o < 0) return null;
    const st = s[o - 1] === '√' ? o - 1 : o;
    if (isLetter(s[st - 1]) || /[\^_]/.test(s[st - 1] ?? '')) return null; // sin(…)/2, x^(…)/2: bỏ qua
    return { start: st, tex: s[st] === '√' || o < last ? runToTex(s.slice(st, i + 1)) : runToTex(s.slice(o + 1, i)) };
  }
  let st = i + 1;
  while (st > 0 && ATOM.test(s[st - 1])) st--;
  const run = s.slice(st, i + 1);
  return atomOk(run, s[st - 1], undefined) ? { start: st, tex: charsToTex(run) } : null;
}
function rightOperand(s: string, slash: number) {
  let i = slash + 1;
  if (s[i] === ' ') i++;
  if (s[i] === '(') {
    const c = balancedFwd(s, i);
    return c < 0 ? null : { end: c + 1, tex: runToTex(s.slice(i + 1, c)) };
  }
  let en = i;
  while (en < s.length && ATOM.test(s[en])) en++;
  let run = s.slice(i, en);
  while (/[.,]$/.test(run)) { run = run.slice(0, -1); en--; }
  return atomOk(run, undefined, s[en]) ? { end: en, tex: charsToTex(run) } : null;
}

const TYPO: [RegExp, string][] = [[/<=>/g, '⇔'], [/<=/g, '≤'], [/>=/g, '≥'], [/=>/g, '⇒'], [/(?<=\s)!=/g, '≠']];
const MATH_SYM = /[=+\-−×·:/<>≤≥≠±∓∈∉⊂∪∩→⇒⇔√²³¹⁰⁴-⁹ⁿ₀-₉ₙ()[\]{};,.'|°∞∠⊥∥≈△π α-ωΔΩℝℕℤℚ∅…\uE000-\uEFFF]/;
const OPS = /[=+\-−×·:/<>≤≥≠±∈∉⊂∪∩→⇒⇔√²³⁰⁴-⁹ⁿπα-ωΔΩ∞]/;

function tokens(text: string) {
  const out: { t: string; math: boolean }[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = text[i], prev = out[out.length - 1];
    // Ngày tháng "ngày 20/11", "20/11/2026" và nhãn ý "a)" đầu câu không phải công thức
    const skip = text.slice(i).match(/^\d{1,2}\/\d{1,2}\/\d{4}(?!\d)/) ?? (/(?:ngày|Ngày)\s$/.test(text.slice(0, i)) ? text.slice(i).match(/^\d{1,2}\/\d{1,2}/) : null)
      ?? (/(?:^|[\n.;:]\s*)$/.test(text.slice(0, i)) ? text.slice(i).match(/^[a-f]\)(?=\s)/) : null);
    if (skip) { out.push({ t: skip[0], math: false }); i += skip[0].length; continue; }
    const name = prev?.math && prev.t === '_' ? text.slice(i).match(/^\p{L}{2,5}(?!\p{L})/u) : null; // C_đáy, S_xq
    if (name) { out.push({ t: name[0], math: true }); i += name[0].length; continue; }
    if (/[A-Za-z]/.test(ch)) {
      let j = i;
      while (j < text.length && /[A-Za-z]/.test(text[j])) j++;
      const w = text.slice(i, j);
      const script = !!prev?.math && /[\^_]$/.test(prev.t);
      const isMath = w.length === 1 || FUNCS.includes(w) || (script && w.length <= 4) || (/^[A-Z]{2,4}$/.test(w) && text[j] === '_');
      out.push({ t: w, math: isMath && !isWordLetter(text[j]) && !isWordLetter(text[i - 1]) });
      i = j; continue;
    }
    if (/\d/.test(ch)) { let j = i; while (j < text.length && /\d/.test(text[j])) j++; out.push({ t: text.slice(i, j), math: true }); i = j; continue; }
    if (ch === '^' || ch === '_') { out.push({ t: ch, math: !!prev?.math && /[\p{L}\d)\]}'\uE000-\uEFFF]$/u.test(prev.t) && !!scriptArg(text, i + 1) }); i++; continue; }
    out.push({ t: ch, math: MATH_SYM.test(ch) || (/[{}]/.test(ch) && !!prev?.math) });
    i++;
  }
  return out;
}

function runToTex(run: string): string {
  const spans: { start: number; end: number; tex: string }[] = [];
  for (let k = 0; k < run.length; k++) {
    if (run[k] !== '/' || run[k + 1] === '/' || run[k - 1] === '/') continue;
    const L = leftOperand(run, k), R = rightOperand(run, k);
    if (L && R) spans.push({ start: L.start, end: R.end, tex: `\\frac{${L.tex}}{${R.tex}}` });
  }
  // Phân số ngoài cùng trước; phân số lồng bên trong đã được dựng khi đệ quy vào tử và mẫu.
  const taken: typeof spans = [];
  for (const sp of [...spans].sort((a, b) => (b.end - b.start) - (a.end - a.start))) if (!taken.some((t) => sp.start < t.end && t.start < sp.end)) taken.push(sp);
  taken.sort((a, b) => a.start - b.start);
  let out = '', pos = 0;
  for (const t of taken) { out += charsToTex(run.slice(pos, t.start)) + t.tex; pos = t.end; }
  out += charsToTex(run.slice(pos));
  return out
    .replace(/(\d),(\d)/g, '$1{,}$2')
    .replace(/\\in\s*([RNZQ])(?![A-Za-z])/g, '\\in \\mathbb{$1}')
    .replace(/\s+/g, ' ').trim();
}

const FORMULA = /(\\\([\s\S]*?\\\)|⟦img:[^⟧]*⟧)/;
const STRONG = /[\^_]/;
/** Trả công thức có sẵn về chỗ cũ; ngay sau "^" "_" thì chỉ phần tử đầu tiên là số mũ / chỉ số. */
const fillHoles = (tex: string, holes: string[]) => tex.replace(/([\^_]?)([\uE000-\uEFFF])/g, (_, op: string, c: string) => {
  const inner = holes[c.charCodeAt(0) - 0xe000];
  if (!op) return inner;
  const head = inner.match(/^\s*(-?\d+)([\s\S]*)$/);
  if (head) return `${op}{${head[1]}}${head[2]}`;
  return /[=<>]|\\(?:le|ge|ne|to|in)(?![a-z])/.test(inner) ? op + inner.trimStart() : `${op}{${inner}}`;
});

/** onlyTyped: chỉ dựng cụm có "^" "_" (không thể là văn xuôi), dùng lúc hiển thị. */
function prettifyMixed(src: string, onlyTyped: boolean) {
  if (HOLE.test(src)) return src;
  const holes: string[] = [];
  return src.split(/(⟦img:[^⟧]*⟧)/).map((chunk) => {
    if (chunk.startsWith('⟦')) return chunk;
    const text = chunk.split(FORMULA).map((p) => {
      if (!p.startsWith('\\(') || holes.length >= 0xfff) return p;
      holes.push(p.slice(2, -2));
      return String.fromCharCode(0xe000 + holes.length - 1);
    }).join('');
    return prettifyPlain(text, onlyTyped, holes);
  }).join('');
}

function prettifyPlain(text: string, onlyTyped: boolean, holes: string[]) {
  const restore = (s: string) => s.replace(/[\uE000-\uEFFF]/g, (c) => `\\(${holes[c.charCodeAt(0) - 0xe000]}\\)`);
  text = text.replace(/(?<![A-Za-z])([mcdk]m)\^([23])(?!\d)/g, (_, u, n) => u + (n === '2' ? '²' : '³'));
  if (!onlyTyped) for (const [re, to] of TYPO) text = text.replace(re, to);
  const wrap = (buf: string, typed: boolean) => {
    const m = buf.match(/^([\s,.;:+=]*)([\s\S]*?)([\s,.;:(+\-=]*)$/)!;
    const core = m[2];
    const worth = core.replace(/\s/g, '').length >= 2 && !/^[/)]/.test(core) && balanced(fillHoles(core, holes)) &&
      (typed || OPS.test(core) || FUNCS.some((f) => new RegExp('(^|[^A-Za-z])' + f + '(?![A-Za-z]{2})').test(core)));
    return worth ? `${m[1]}\\(${fillHoles(runToTex(core), holes)}\\)${restore(m[3])}` : restore(buf);
  };
  let out = '', buf = '';
  const flush = () => {
    if (STRONG.test(buf)) out += wrap(buf, true);
    else out += onlyTyped ? restore(buf) : buf.split(/([\uE000-\uEFFF])/).map((p) => (HOLE.test(p) ? restore(p) : p && wrap(p, false))).join('');
    buf = '';
  };
  for (const tk of tokens(text)) { if (tk.math) buf += tk.t; else { flush(); out += restore(tk.t); } }
  flush();
  return out;
}

/** Lúc hiển thị: "u_n", "x^2 + 1", "(-2)^\(4\)" còn là chữ thường → công thức. Phần còn lại giữ nguyên. */
export const joinTypedMath = (s: string) => (STRONG.test(s) ? prettifyMixed(s.replace(SPLIT_RATIO, '\\(\\frac{$1_{$2}}{$3_{$4}}'), true) : s);
// Bản nhập cũ cắt "u_5/u_2" thành u_\(\frac{5}{u}\)_\(2…\)
const SPLIT_RATIO = /([A-Za-z])_\\\(\\frac\{(\w+)\}\{([A-Za-z])\}\\\)_\\\((\d+|[a-z](?![A-Za-z]))/g;

const GROUP_CMD = /(\\(?:text|textbf|textit|textrm|mbox|mathrm|mathbf|mathbb|mathcal|operatorname\*?|begin|end|color|textcolor)\s*\{[^{}]*\}(?:\{[lcr|\s]*\})?|\\[A-Za-z]+)/;
const PHRASE = /(\s*)(?<!\p{L})(\p{L}+(?:[ ,.]+\p{L}+)*)(?!\p{L})(\s*)/gu;
const isPhrase = (w: string) => /[À-ÃÈ-ÊÌÍÒ-ÕÙÚÝà-ãè-êìíò-õùúýĂăĐđĨĩŨũƠơƯưẠ-ỹ]/.test(w) || (/\s/.test(w) && w.split(/[ ,.]+/).filter((x) => /^[A-Za-z]?[a-z]{2,}$/.test(x)).length >= 2);

/** Dọn cách viết tắt bên trong một công thức LaTeX trước khi đưa cho KaTeX. */
export function tidyTex(tex: string): string {
  let s = tex.replace(/<=>/g, '\\Leftrightarrow ').replace(/=>/g, '\\Rightarrow ').replace(/<=/g, '\\le ').replace(/>=/g, '\\ge ').replace(/->/g, '\\to ')
    .replace(/(?<!\/)\/\/(?!\/)/g, '\\mathrel{/\\!/}').replace(/(?<=[\w)}\]]) \. (?=[\w({[\\])/g, ' \\cdot ');
  for (let i = s.indexOf('√'); i >= 0; i = s.indexOf('√', i + 1)) {
    const at = i + 1 + (s.slice(i + 1).match(/^\s*/)![0].length);
    const j = s[at] === '{' ? balancedFwd(s, at, '{', '}') : -1;
    const g = j > 0 ? { inner: s.slice(at + 1, j), end: j + 1 } : sqrtArg(s, at);
    if (g) s = `${s.slice(0, i)}\\sqrt{${g.inner}}${s.slice(g.end)}`;
  }
  s = s.replace(/\\hat\s*\{([A-Z]{2,})\}/g, '\\widehat{$1}').replace(/\\vec\s*\{([A-Z]{2,})\}/g, '\\overrightarrow{$1}');
  s = s.split(GROUP_CMD).map((p, i) => (i % 2 ? p : p
    .replace(/(?<![A-Za-z])(?:arcsin|arccos|arctan|sin|cos|tan|cot|log|ln|lim)(?![A-Za-z])/g, '\\$& ')
    .replace(/(\d)\s*([mcdk]m)(?![A-Za-z])/g, '$1\\,\\mathrm{$2}')
    .replace(PHRASE, (all, a: string, w: string, b: string) => (isPhrase(w) ? `\\text{${a && ' '}${w}${b && ' '}}` : all)))).join('');
  // Phân số trong hệ phương trình / ma trận: cỡ đầy đủ và giãn dòng để hai dòng không đè nhau
  if (/\\begin\{/.test(s) && /\\[dt]?frac/.test(s)) s = s.replace(/\\frac(?![A-Za-z])/g, '\\dfrac').replace(/\\\\(?!\s*\[)/g, '\\\\[0.55em]');
  return s;
}

/** Bọc công thức gõ bằng chữ thành \( … \). Giữ nguyên LaTeX sẵn có (\( … \), $…$) và token ảnh ⟦img:…⟧. */
export function prettifyPlainMath(s: string | null): string | null {
  if (!s) return s;
  // "$200 … $280" là giá tiền: dấu $ đóng không đứng sau khoảng trắng và không đứng trước chữ số
  s = s.replace(/\$(?!\s)([^$\n]*[^$\s])\$(?!\d)/g, (_, t) => `\\(${t}\\)`);
  return prettifyMixed(s, false);
}
