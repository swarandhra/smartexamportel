// highlight.ts - tiny tokenizer for the exam code editor (Python / Java / HTML).
// Returns plain tokens that the editor renders as React spans, so nothing is ever injected as raw HTML.

export type Lang = 'python' | 'java' | 'html';
export type TokenClass = 'cmt' | 'str' | 'num' | 'kw' | 'bi' | 'fn' | 'typ' | 'op' | 'tag' | 'attr' | 'txt';
export interface Token { t: string; c: TokenClass }

type Rule = [TokenClass, RegExp];

const PY_RULES: Rule[] = [
  ['txt', /\s+/y],
  ['cmt', /#[^\n]*/y],
  ['str', /[rRbBfFuU]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')/y],
  ['num', /(?:0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*\.?[\d_]*(?:[eE][+-]?\d+)?j?)\b/y],
  ['kw', /(?:False|None|True|and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield|match|case)\b/y],
  ['bi', /(?:abs|all|any|bin|bool|bytes|callable|chr|dict|divmod|enumerate|filter|float|format|frozenset|getattr|hasattr|hash|hex|id|input|int|isinstance|issubclass|iter|len|list|map|max|min|next|object|oct|open|ord|pow|print|range|repr|reversed|round|set|setattr|slice|sorted|str|sum|super|tuple|type|zip|Exception|ValueError|TypeError|KeyError|IndexError|NameError|AttributeError|ZeroDivisionError|StopIteration|RuntimeError|NotImplementedError)\b/y],
  ['typ', /(?:self|cls)\b/y],
  ['fn', /[A-Za-z_]\w*(?=\s*\()/y],
  ['txt', /[A-Za-z_]\w*/y],
  ['op', /[+\-*/%=<>!&|^~@]+|[(){}[\].,:;]/y],
];

const JAVA_RULES: Rule[] = [
  ['txt', /\s+/y],
  ['cmt', /\/\/[^\n]*|\/\*[\s\S]*?\*\//y],
  ['str', /"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/y],
  ['bi', /@\w+/y],
  ['num', /(?:0[xX][0-9a-fA-F_]+|\d[\d_]*\.?[\d_]*(?:[eE][+-]?\d+)?[fFdDlL]?)\b/y],
  ['kw', /(?:abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|var|void|volatile|while|true|false|null|record|sealed|yield)\b/y],
  ['typ', /[A-Z]\w*\b/y],
  ['fn', /[A-Za-z_$]\w*(?=\s*\()/y],
  ['txt', /[A-Za-z_$]\w*/y],
  ['op', /[+\-*/%=<>!&|^~?]+|[(){}[\].,:;]/y],
];

function tokenizeRules(src: string, rules: Rule[]): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    let matched = false;
    for (const [cls, re] of rules) {
      re.lastIndex = i;
      const m = re.exec(src);
      if (m && m[0].length > 0) {
        out.push({ t: m[0], c: cls });
        i += m[0].length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      out.push({ t: src[i], c: 'txt' });
      i++;
    }
  }
  return out;
}

function tokenizeHtml(src: string): Token[] {
  const out: Token[] = [];
  const push = (c: TokenClass, t: string) => { if (t) out.push({ t, c }); };
  let i = 0;
  while (i < src.length) {
    if (src.startsWith('<!--', i)) {
      const e = src.indexOf('-->', i);
      const end = e < 0 ? src.length : e + 3;
      push('cmt', src.slice(i, end));
      i = end;
      continue;
    }
    if (/^<!\w/.test(src.slice(i, i + 3))) {
      const e = src.indexOf('>', i);
      const end = e < 0 ? src.length : e + 1;
      push('kw', src.slice(i, end));
      i = end;
      continue;
    }
    const open = /^<\/?[A-Za-z][\w:-]*/.exec(src.slice(i));
    if (open) {
      push('tag', open[0]);
      i += open[0].length;
      while (i < src.length && src[i] !== '>') {
        const rest = src.slice(i);
        let m: RegExpExecArray | null;
        if ((m = /^\s+/.exec(rest))) { push('txt', m[0]); i += m[0].length; continue; }
        if ((m = /^"[^"]*"|^'[^']*'/.exec(rest))) { push('str', m[0]); i += m[0].length; continue; }
        if ((m = /^[A-Za-z_:@][\w:.-]*/.exec(rest))) { push('attr', m[0]); i += m[0].length; continue; }
        if (src[i] === '=') { push('op', '='); i++; continue; }
        if (src[i] === '/') { push('tag', '/'); i++; continue; }
        push('txt', src[i]); i++;
      }
      if (src[i] === '>') { push('tag', '>'); i++; }
      continue;
    }
    const next = src.indexOf('<', i + 1);
    const end = next < 0 ? src.length : next;
    push('txt', src.slice(i, end));
    i = end;
  }
  return out;
}

export function highlight(src: string, lang: Lang): Token[] {
  if (!src) return [];
  try {
    if (lang === 'html') return tokenizeHtml(src);
    return tokenizeRules(src, lang === 'python' ? PY_RULES : JAVA_RULES);
  } catch {
    return [{ t: src, c: 'txt' }]; // never let highlighting break the editor
  }
}
