// pythonRunner.ts - runs student Python against test cases fully in the browser (Pyodide in a Web Worker).
// The worker isolates the exam page: an infinite loop is killed by a timeout and never freezes the UI.
// Pyodide (~10 MB) is fetched from the jsDelivr CDN the first time Python is run, then cached by the browser.

const PYODIDE_VERSION = '0.27.7';
const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

export interface PyTestCase { input: string; expected: string }
export interface PyCaseResult { input: string; expected: string; actual: string; passed: boolean }

// Runs one function-style test case: evaluates entry(argExpr) in the student's namespace and compares the result.
const HELPER_PY = String.raw`
import ast

def __exam_call(code, entry, arg_expr, expected, forbidden):
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return ["error", "SyntaxError: " + str(e.msg) + " (line " + str(e.lineno) + ")", False]
    for n in ast.walk(tree):
        if isinstance(n, ast.Call):
            f = n.func
            nm = f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else None)
            if nm is not None and nm in forbidden:
                return ["error", "Not allowed: " + nm + "() cannot be used in this question", False]
    g = {"__name__": "__main__"}
    try:
        exec(compile(tree, "<student>", "exec"), g)
        if entry not in g or not callable(g[entry]):
            return ["error", "NameError: function '" + entry + "' is not defined", False]
        result = eval(entry + "(" + arg_expr + ")", g)
    except BaseException as e:
        return ["error", type(e).__name__ + ": " + str(e), False]
    actual = result if isinstance(result, str) else repr(result)
    exp = expected.strip()
    if isinstance(result, str):
        passed = result.strip() == exp or repr(result) == exp
    else:
        try:
            lit = ast.literal_eval(exp)
            passed = (result == lit) and (type(result) is type(lit))
        except Exception:
            passed = repr(result) == exp
    return ["ok", actual, bool(passed)]
`;

const WORKER_SOURCE = `
let pyodide = null;
let ready = null;
function init() {
  if (!ready) {
    importScripts('${PYODIDE_BASE}pyodide.js');
    ready = loadPyodide({ indexURL: '${PYODIDE_BASE}' }).then(p => { pyodide = p; p.runPython(${JSON.stringify(HELPER_PY)}); });
  }
  return ready;
}
self.onmessage = async (e) => {
  const { id, type, code, stdin, entry, argExpr, expected, forbidden } = e.data;
  try {
    await init();
    if (type === 'init') { self.postMessage({ id, ok: true }); return; }
    if (type === 'call') {
      const fn = pyodide.globals.get('__exam_call');
      const forb = pyodide.toPy(forbidden || []);
      const res = fn(code, entry, argExpr, expected, forb);
      const arr = res.toJs();
      res.destroy(); forb.destroy(); fn.destroy();
      self.postMessage({ id, ok: true, status: arr[0], actual: arr[1], passed: arr[2] });
      return;
    }
    const out = [];
    const err = [];
    pyodide.setStdout({ batched: (s) => out.push(s) });
    pyodide.setStderr({ batched: (s) => err.push(s) });
    const lines = String(stdin).split('\\n');
    let i = 0;
    pyodide.setStdin({ stdin: () => (i < lines.length ? lines[i++] : null) });
    const globals = pyodide.globals.get('dict')();
    try {
      await pyodide.runPythonAsync(code, { globals });
      self.postMessage({ id, ok: true, stdout: out.join('\\n'), stderr: err.join('\\n') });
    } catch (ex) {
      const msg = String(ex && ex.message ? ex.message : ex);
      // Keep only the last traceback line (e.g. "NameError: name 'x' is not defined")
      const last = msg.trim().split('\\n').filter(Boolean).pop() || msg;
      self.postMessage({ id, ok: false, stdout: out.join('\\n'), error: last });
    } finally {
      globals.destroy();
    }
  } catch (fatal) {
    self.postMessage({ id, ok: false, fatal: true, error: 'Python engine could not load: ' + String(fatal && fatal.message ? fatal.message : fatal) });
  }
};
`;

let worker: Worker | null = null;
let nextId = 1;

function getWorker(): Worker {
  if (!worker) {
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    worker = new Worker(url);
  }
  return worker;
}

let engineReady = false;
function killWorker() {
  if (worker) { worker.terminate(); worker = null; }
  engineReady = false; // a fresh worker has to initialise again (fast: files are cached)
}

interface RunResult { ok: boolean; stdout: string; error?: string; fatal?: boolean; timedOut?: boolean; status?: string; actual?: string; passed?: boolean }

// Runs are serialised: a timeout terminates the shared worker, which must never cut off another run.
let queue: Promise<unknown> = Promise.resolve();
function runOnce(type: 'init' | 'run' | 'call', code: string, stdin: string, timeoutMs: number, extra: Record<string, unknown> = {}): Promise<RunResult> {
  const next = queue.then(() => runNow(type, code, stdin, timeoutMs, extra));
  queue = next.catch(() => undefined);
  return next;
}

function runNow(type: 'init' | 'run' | 'call', code: string, stdin: string, timeoutMs: number, extra: Record<string, unknown>): Promise<RunResult> {
  return new Promise((resolve) => {
    const w = getWorker();
    const id = nextId++;
    const timer = setTimeout(() => {
      w.removeEventListener('message', onMsg);
      killWorker(); // the only reliable way to stop an infinite loop
      resolve({ ok: false, stdout: '', error: 'Time limit exceeded (possible infinite loop)', timedOut: true });
    }, timeoutMs);
    const onMsg = (e: MessageEvent) => {
      if (e.data.id !== id) return;
      clearTimeout(timer);
      w.removeEventListener('message', onMsg);
      resolve({ ok: !!e.data.ok, stdout: e.data.stdout || '', error: e.data.error, fatal: e.data.fatal, status: e.data.status, actual: e.data.actual, passed: e.data.passed });
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, type, code, stdin, ...extra });
  });
}

/** Loads the Python engine ahead of time (call when a Python question is shown). Resolves false if it cannot load. */
export async function warmUpPython(): Promise<boolean> {
  if (engineReady) return true;
  const r = await runOnce('init', '', '', 90000);
  if (!r.ok) { killWorker(); return false; }
  engineReady = true;
  return true;
}

// Compare like the Java runner does for strings: ignore trailing whitespace on each line and at the end.
const normalise = (s: string) => s.replace(/\r/g, '').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim();

/**
 * Runs `code` once per test case. `input` is fed to input()/sys.stdin (use \n for several lines);
 * the program's printed output is compared with `expected`.
 */
export async function runPythonTests(code: string, tests: PyTestCase[], timeoutMs = 5000): Promise<PyCaseResult[]> {
  // Load the engine first so the per-test time limit only measures the student's program.
  if (!(await warmUpPython())) {
    return tests.map(tc => ({ input: tc.input, expected: tc.expected, actual: 'Python engine could not load. Check your internet connection and try again.', passed: false }));
  }
  const results: PyCaseResult[] = [];
  for (const t of tests) {
    if (!engineReady && !(await warmUpPython())) break; // worker was killed by a previous timeout
    const r = await runOnce('run', code, t.input, timeoutMs);
    const actual = r.ok ? normalise(r.stdout) : (r.error || 'Error');
    results.push({ input: t.input, expected: t.expected, actual, passed: r.ok && actual === normalise(t.expected) });
  }
  return results;
}

/** Name of the first function defined in a starter template, e.g. "def second_largest(numbers):" -> "second_largest". */
export function entryFromTemplate(template?: string): string | null {
  const m = /^\s*def\s+([A-Za-z_]\w*)\s*\(/m.exec(template || '');
  return m ? m[1] : null;
}

/**
 * Function-style questions: for each test case, calls entry(<input>) and compares the returned value with `expected`
 * (strings compare as plain text, everything else by value and type, so dict key order does not matter).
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
  const results: PyCaseResult[] = [];
  for (const t of tests) {
    if (!engineReady && !(await warmUpPython())) { results.push({ input: t.input, expected: t.expected, actual: 'Python engine could not restart', passed: false }); continue; }
    const r = await runOnce('call', code, '', opts.timeoutMs ?? 5000, { entry, argExpr: t.input, expected: t.expected, forbidden: opts.forbidden || [] });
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
