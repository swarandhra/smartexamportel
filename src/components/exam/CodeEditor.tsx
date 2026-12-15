// CodeEditor - a lightweight IDE for the exam: syntax highlighting, auto-indent, smart Tab/Backspace
// and bracket pairing. A transparent textarea sits on top of a highlighted <pre>, so typing, the caret,
// selection and native undo all behave exactly like a normal textarea.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { highlight } from '../../utils/highlight';
import type { Lang } from '../../utils/highlight';

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" };
const CLOSERS = new Set([')', ']', '}', '"', "'"]);
const countLines = (s: string, pos: number) => {
  let n = 0;
  for (let i = 0; i < pos && i < s.length; i++) if (s[i] === '\n') n++;
  return n;
};

interface Props {
  name: string;
  value: string;
  language: Lang;
  placeholder?: string;
  onChange: (v: string) => void;
}

export default function CodeEditor({ name, value, language, placeholder, onChange }: Props) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const pre = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const pending = useRef<[number, number] | null>(null);
  const [caretLine, setCaretLine] = useState(0);

  const unit = language === 'python' ? '    ' : '  ';
  const lineCount = useMemo(() => value.split('\n').length, [value]);
  const tokens = useMemo(() => highlight(value, language), [value, language]);

  // React re-renders reset the DOM caret, so re-apply the position we asked for after the value lands.
  useLayoutEffect(() => {
    const el = ta.current;
    if (!pending.current || !el) return;
    const [s, e] = pending.current;
    pending.current = null;
    el.selectionStart = s;
    el.selectionEnd = e;
    setCaretLine(countLines(el.value, s));
  });

  const syncScroll = () => {
    const el = ta.current;
    if (!el) return;
    if (pre.current) {
      pre.current.scrollTop = el.scrollTop;
      pre.current.scrollLeft = el.scrollLeft;
    }
    if (gutter.current) gutter.current.scrollTop = el.scrollTop;
  };

  /** Replaces [from,to) with text and leaves the caret at selStart..selEnd. Uses execCommand so Ctrl+Z still works. */
  const edit = (from: number, to: number, text: string, selStart: number, selEnd = selStart) => {
    const el = ta.current;
    if (!el) return;
    if (from === to && text === '') return;
    pending.current = [selStart, selEnd];
    el.selectionStart = from;
    el.selectionEnd = to;
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch {
      ok = false;
    }
    if (ok) {
      el.selectionStart = selStart;
      el.selectionEnd = selEnd;
      setCaretLine(countLines(el.value, selStart));
    } else {
      const next = el.value.slice(0, from) + text + el.value.slice(to);
      onChange(next);
    }
    requestAnimationFrame(syncScroll);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // Never interfere with the proctoring key blockers or native shortcuts.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.currentTarget;
    const v = el.value;
    const s = el.selectionStart;
    const en = el.selectionEnd;
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    const lineEndIdx = v.indexOf('\n', en) === -1 ? v.length : v.indexOf('\n', en);
    const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];

    if (e.key === 'Enter') {
      e.preventDefault();
      const fullLine = v.slice(lineStart, v.indexOf('\n', lineStart) === -1 ? v.length : v.indexOf('\n', lineStart));
      const base = indentOf(fullLine);
      const beforeCaret = v.slice(lineStart, s).trim();
      const prev = v[s - 1];
      const next = v[en];

      // Caret between a bracket pair: open a blank indented line and push the closer down.
      if (prev && next && PAIRS[prev] === next && prev !== '"' && prev !== "'") {
        const text = '\n' + base + unit + '\n' + base;
        edit(s, en, text, s + 1 + base.length + unit.length);
        return;
      }
      let indent = base;
      const opensBlock = language === 'python' ? beforeCaret.endsWith(':') : /[{([]$/.test(beforeCaret);
      if (opensBlock) indent += unit;
      edit(s, en, '\n' + indent, s + 1 + indent.length);
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const spansLines = v.slice(s, en).includes('\n');
      if (spansLines) {
        const block = v.slice(lineStart, lineEndIdx);
        const next = block
          .split('\n')
          .map(l => {
            if (!e.shiftKey) return l.trim() === '' ? l : unit + l;
            const lead = /^[ \t]*/.exec(l)![0];
            return l.slice(Math.min(unit.length, lead.length));
          })
          .join('\n');
        edit(lineStart, lineEndIdx, next, lineStart, lineStart + next.length);
        return;
      }
      if (e.shiftKey) {
        const lead = /^[ \t]*/.exec(v.slice(lineStart, s))![0];
        const remove = Math.min(unit.length, lead.length);
        if (remove > 0) edit(lineStart, lineStart + remove, '', Math.max(lineStart, s - remove));
        return;
      }
      edit(s, en, unit, s + unit.length);
      return;
    }

    if (e.key === 'Backspace' && s === en) {
      const before = v.slice(lineStart, s);
      if (before.length > 0 && /^ +$/.test(before) && before.length % unit.length === 0) {
        e.preventDefault();
        edit(s - unit.length, s, '', s - unit.length);
        return;
      }
      const prev = v[s - 1];
      const next = v[s];
      if (prev && next && PAIRS[prev] === next) {
        e.preventDefault();
        edit(s - 1, s + 1, '', s - 1);
      }
      return;
    }

    if (e.key.length === 1) {
      const ch = e.key;
      const next = v[en];
      const prev = v[s - 1];
      // Typing the closer that is already there just steps over it.
      if (s === en && CLOSERS.has(ch) && next === ch) {
        e.preventDefault();
        el.selectionStart = el.selectionEnd = s + 1;
        setCaretLine(countLines(v, s + 1));
        return;
      }
      const close = PAIRS[ch];
      if (!close) return;
      const isQuote = ch === '"' || ch === "'";
      if (s !== en) {
        e.preventDefault();
        edit(s, en, ch + v.slice(s, en) + close, s + 1, en + 1);
        return;
      }
      // Don't auto-close when it would split a word (e.g. an apostrophe in a comment).
      if (isQuote && ((prev && /[\w"']/.test(prev)) || (next && /[\w"']/.test(next)))) return;
      if (!isQuote && next && /[\w]/.test(next)) return;
      e.preventDefault();
      edit(s, en, ch + close, s + 1);
    }
  };

  const trackCaret = (el: HTMLTextAreaElement) => setCaretLine(countLines(el.value, el.selectionStart));

  return (
    <div className="xm-editor">
      <div className="xm-editor__gutter" ref={gutter} aria-hidden="true">
        {Array.from({ length: lineCount }, (_, i) => (
          <div key={i} className={i === caretLine ? 'is-active' : undefined}>{i + 1}</div>
        ))}
      </div>
      <div className="xm-editor__wrap">
        <pre className="xm-editor__hl" ref={pre} aria-hidden="true">
          {tokens.map((t, i) => (t.c === 'txt' ? t.t : <span key={i} className={`tk-${t.c}`}>{t.t}</span>))}
          {'\n'}
        </pre>
        <textarea
          ref={ta}
          className="xm-editor__area"
          name={name}
          value={value}
          placeholder={placeholder}
          aria-label="Code editor"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          wrap="off"
          onChange={e => { onChange(e.target.value); trackCaret(e.target); }}
          onKeyDown={onKeyDown}
          onScroll={syncScroll}
          onSelect={e => trackCaret(e.currentTarget)}
          onClick={e => trackCaret(e.currentTarget)}
        />
      </div>
    </div>
  );
}
