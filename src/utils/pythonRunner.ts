// pythonRunner.ts - runs student Python against test cases fully in the browser (Pyodide in a Web Worker).
// The worker isolates the exam page: an infinite loop is killed by a timeout and never freezes the UI.
// Pyodide and any needed packages (numpy / pandas / matplotlib) are fetched from the jsDelivr CDN the
// first time Python is needed, then cached by the browser.
import { useSyncExternalStore } from 'react';

const PYODIDE_VERSION = '0.27.7';
const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

export interface PyTestCase { input: string; expected: string }
export interface PyCaseResult { input: string; expected: string; actual: string; passed: boolean }

/** Modules a question may import, mapped to the Pyodide package that provides them. */
const MODULE_PACKAGES: Record<string, string> = {
  numpy: 'numpy',
  pandas: 'pandas',
  matplotlib: 'matplotlib',
  scipy: 'scipy',
  sklearn: 'scikit-learn',
};

/** Scans question text / templates for imports and returns the Pyodide packages to preload. */
export function packagesForSource(sources: (string | undefined)[]): string[] {
  const text = sources.filter(Boolean).join('\n');
  const found = new Set<string>();
  for (const [mod, pkg] of Object.entries(MODULE_PACKAGES)) {
    if (new RegExp(`(^|\\n)\\s*(import|from)\\s+${mod}\\b`).test(text) || new RegExp(`\\b${mod}\\.`).test(text)) {
      found.add(pkg);
    }
  }
  return [...found];
}

// Helper installed into the Python runtime: runs one function-style test case and compares the result.
// Values are normalised first (numpy scalars/arrays and pandas objects become plain Python), so a correct
// answer is not failed over np.int64 vs int, and floats compare with a small tolerance.
const HELPER_PY = String.raw`
import ast, math, os, sys

try:
    import numpy as np
except Exception:
    np = None
try:
    import pandas as pd
except Exception:
    pd = None
try:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
except Exception:
    matplotlib = None
    plt = None

__exam_preamble = {"os": os, "sys": sys}
for __k, __v in (("np", np), ("numpy", np), ("pd", pd), ("pandas", pd), ("plt", plt), ("matplotlib", matplotlib)):
    if __v is not None:
        __exam_preamble[__k] = __v

def __exam_norm(v, depth=0):
    """Reduce numpy / pandas values to plain Python so comparisons are about the data, not the type."""
    if depth > 12:
        return v
    if isinstance(v, (str, bytes, bool)) or v is None:
        return v
    mod = type(v).__module__.split(".")[0]
    if mod in ("numpy", "pandas"):
        if hasattr(v, "to_dict") and hasattr(v, "columns"):      # DataFrame
            return __exam_norm(v.to_dict("list"), depth + 1)
        if hasattr(v, "tolist"):                                   # ndarray, Series, numpy scalar
            try:
                return __exam_norm(v.tolist(), depth + 1)
            except Exception:
                pass
        if hasattr(v, "item"):
            try:
                return __exam_norm(v.item(), depth + 1)
            except Exception:
                pass
    if isinstance(v, dict):
        return {__exam_norm(k, depth + 1): __exam_norm(x, depth + 1) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [__exam_norm(x, depth + 1) for x in v]   # list and tuple compare as the same shape
    if isinstance(v, (set, frozenset)):
        try:
            return sorted(__exam_norm(x, depth + 1) for x in v)
        except Exception:
            return [__exam_norm(x, depth + 1) for x in v]
    return v

def __exam_eq(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        fa, fb = float(a), float(b)
        if math.isnan(fa) and math.isnan(fb):
            return True
        return math.isclose(fa, fb, rel_tol=1e-6, abs_tol=1e-6)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(__exam_eq(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        if len(a) != len(b) or set(a.keys()) != set(b.keys()):
            return False
        return all(__exam_eq(a[k], b[k]) for k in a)
    return a == b

def __exam_squash(s):
    """Whitespace removed and quotes unified, matching how the portal compares other answers."""
    return "".join(str(s).split()).replace('"', "'")

def __exam_call(code, entry, arg_expr, expected, forbidden):
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return ["error", type(e).__name__ + ": " + str(e.msg) + " (line " + str(e.lineno) + ")", False]
    for n in ast.walk(tree):
        if isinstance(n, ast.Call):
            f = n.func
            nm = f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else None)
            if nm is not None and nm in forbidden:
                return ["error", "Not allowed: " + nm + "() cannot be used in this question", False]
    g = dict(__exam_preamble)
    g["__name__"] = "__main__"
    try:
        exec(compile(tree, "<student>", "exec"), g)
        if entry not in g or not callable(g[entry]):
            return ["error", "NameError: function '" + entry + "' is not defined", False]
        result = eval(entry + "(" + arg_expr + ")", g)
    except BaseException as e:
        msg = str(e).strip().split("\n")[-1] if str(e).strip() else ""
        return ["error", type(e).__name__ + (": " + msg if msg else ""), False]
    finally:
        if plt is not None:
            try:
                plt.close("all")   # never leak figures between test cases
            except Exception:
                pass
    try:
        actual = result if isinstance(result, str) else repr(result)
    except Exception:
        actual = "<unprintable result>"
    exp = expected.strip()
    try:
        passed = __exam_eq(__exam_norm(result), __exam_norm(ast.literal_eval(exp)))
    except Exception:
        # Expected is not a Python literal (e.g. a plain message): compare as normalised text.
        passed = __exam_squash(result) == __exam_squash(exp) or __exam_squash(actual) == __exam_squash(exp)
    return ["ok", actual, bool(passed)]
`;

const WORKER_SOURCE = `
let pyodide = null;
let ready = null;
let lastPrepped = null;
function init(packages) {
  if (!ready) {
    importScripts('${PYODIDE_BASE}pyodide.js');
    ready = (async () => {
      const p = await loadPyodide({ indexURL: '${PYODIDE_BASE}' });
      if (packages && packages.length) await p.loadPackage(packages);
      p.runPython(${JSON.stringify(HELPER_PY)});
      // Build the matplotlib font cache now so the first student plot is not slow.
      try { p.runPython("if plt is not None:\\n    _f,_a = plt.subplots(); _a.plot([0,1],[0,1]); plt.close(_f)"); } catch (e) {}
      pyodide = p;
    })();
  }
  return ready;
}
self.onmessage = async (e) => {
  const { id, type, code, entry, argExpr, expected, forbidden, packages } = e.data;
  try {
    await init(packages);
    if (type === 'init') { self.postMessage({ id, ok: true }); return; }
    if (type === 'prep') {
      // Safety net: pull in any package the student imported that the exam scan missed.
      if (code && code !== lastPrepped) {
        lastPrepped = code;
        try { await pyodide.loadPackagesFromImports(code); } catch (err) {}
      }
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'call') {
      const fn = pyodide.globals.get('__exam_call');
      const forb = pyodide.toPy(forbidden || []);
      const res = fn(code, entry, argExpr, expected, forb);
      const arr = res.toJs();
      res.destroy(); forb.destroy(); fn.destroy();
      self.postMessage({ id, ok: true, status: arr[0], actual: arr[1], passed: arr[2] });
      return;
    }
    self.postMessage({ id, ok: false, error: 'Unknown request' });
  } catch (fatal) {
    self.postMessage({ id, ok: false, fatal: true, error: 'Python engine could not load: ' + String(fatal && fatal.message ? fatal.message : fatal) });
  }
};
`;

let worker: Worker | null = null;
let nextId = 1;
let engineReady = false;
let wanted: string[] = [];

// ─── Status, so the exam can show "Python environment: loading / ready / failed" ──────────────
export type PyStatus = 'idle' | 'loading' | 'ready' | 'failed';
let status: PyStatus = 'idle';
const listeners = new Set<() => void>();
const setStatus = (s: PyStatus) => { if (s !== status) { status = s; listeners.forEach(l => l()); } };
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export const getPyStatus = () => status;
export function usePythonStatus(): PyStatus {
  return useSyncExternalStore(subscribe, getPyStatus, () => 'idle' as PyStatus);
}

/** Packages to load at warm-up. Call before warmUpPython() when the exam is known. */
export function setPythonPackages(packages: string[]): void {
  const next = [...new Set(packages)].sort();
  if (next.join(',') !== wanted.join(',')) {
    wanted = next;
    if (engineReady) { killWorker(); } // a new package set needs a fresh engine
  }
}

function getWorker(): Worker {
  if (!worker) {
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    worker = new Worker(url);
  }
  return worker;
}

function killWorker() {
  if (worker) { worker.terminate(); worker = null; }
  engineReady = false;
}

interface RunResult { ok: boolean; error?: string; fatal?: boolean; timedOut?: boolean; status?: string; actual?: string; passed?: boolean }

// Runs are serialised: a timeout terminates the shared worker, which must never cut off another run.
let queue: Promise<unknown> = Promise.resolve();
function runOnce(type: 'init' | 'prep' | 'call', timeoutMs: number, extra: Record<string, unknown> = {}): Promise<RunResult> {
  const next = queue.then(() => runNow(type, timeoutMs, extra));
  queue = next.catch(() => undefined);
  return next;
}

function runNow(type: 'init' | 'prep' | 'call', timeoutMs: number, extra: Record<string, unknown>): Promise<RunResult> {
  return new Promise((resolve) => {
    const w = getWorker();
    const id = nextId++;
    const timer = setTimeout(() => {
      w.removeEventListener('message', onMsg);
      killWorker(); // the only reliable way to stop an infinite loop
      resolve({ ok: false, error: 'Time limit exceeded (possible infinite loop)', timedOut: true });
    }, timeoutMs);
    const onMsg = (e: MessageEvent) => {
      if (e.data.id !== id) return;
      clearTimeout(timer);
      w.removeEventListener('message', onMsg);
      resolve({ ok: !!e.data.ok, error: e.data.error, fatal: e.data.fatal, status: e.data.status, actual: e.data.actual, passed: e.data.passed });
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, type, packages: wanted, ...extra });
  });
}

/**
 * Loads the Python engine and its packages. Safe to call repeatedly.
 * The first call can take a while: numpy, pandas and matplotlib are tens of megabytes.
 */
export async function warmUpPython(): Promise<boolean> {
  if (engineReady) return true;
  setStatus('loading');
  const r = await runOnce('init', 300000);
  if (!r.ok) { killWorker(); setStatus('failed'); return false; }
  engineReady = true;
  setStatus('ready');
  return true;
}

/** Name of the first function defined in a starter template, e.g. "def second_largest(numbers):" -> "second_largest". */
export function entryFromTemplate(template?: string): string | null {
  const m = /^\s*def\s+([A-Za-z_]\w*)\s*\(/m.exec(template || '');
  return m ? m[1] : null;
}

/**
 * Function-style questions: for each test case, calls entry(<input>) and compares the returned value
 * with `expected`. The input string is used exactly as stored, so multi-argument inputs such as
 * `pd.DataFrame({...}), pd.DataFrame({...})` work as written.
 * `forbidden` lists calls that must not appear in the student's code (e.g. ["sort", "max"]).
 */
export async function runPythonFunctionTests(
  code: string, template: string | undefined, tests: PyTestCase[],
  opts: { forbidden?: string[]; timeoutMs?: number; entry?: string } = {}
): Promise<PyCaseResult[]> {
  const entry = opts.entry || entryFromTemplate(template) || entryFromTemplate(code);
  const fail = (msg: string) => tests.map(tc => ({ input: tc.input, expected: tc.expected, actual: msg, passed: false }));
  if (!entry) return fail('No function found. Keep the function name from the starter code.');
  if (!(await warmUpPython())) return fail('Python engine could not load. Check your internet connection and try again.');
  await runOnce('prep', 300000, { code });

  const timeout = opts.timeoutMs ?? 10000;
  const results: PyCaseResult[] = [];
  for (const t of tests) {
    if (!engineReady && !(await warmUpPython())) {
      results.push({ input: t.input, expected: t.expected, actual: 'Python engine could not restart', passed: false });
      continue;
    }
    const r = await runOnce('call', timeout, { code, entry, argExpr: t.input, expected: t.expected, forbidden: opts.forbidden || [] });
    if (r.timedOut) {
      // The same program will time out on every case; report the rest without burning more time.
      const msg = r.error || 'Time limit exceeded';
      for (let k = results.length; k < tests.length; k++) results.push({ input: tests[k].input, expected: tests[k].expected, actual: msg, passed: false });
      break;
    }
    if (!r.ok) { results.push({ input: t.input, expected: t.expected, actual: r.error || 'Error', passed: false }); continue; }
    results.push({ input: t.input, expected: t.expected, actual: r.actual ?? '', passed: !!r.passed });
    // A syntax error or a missing function fails identically for every case.
    if (!r.passed && r.status === 'error' && /^(SyntaxError|IndentationError|TabError|NameError: function)/.test(r.actual || '')) {
      for (let k = results.length; k < tests.length; k++) results.push({ input: tests[k].input, expected: tests[k].expected, actual: r.actual ?? '', passed: false });
      break;
    }
  }
  return results;
}
