// pythonRunner.ts - runs student Python against test cases fully in the browser (Pyodide in a Web Worker).
// The worker isolates the exam page: an infinite loop is killed by a timeout and never freezes the UI.
// Pyodide (~10 MB) is fetched from the jsDelivr CDN the first time Python is run, then cached by the browser.

const PYODIDE_VERSION = '0.27.7';
const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

export interface PyTestCase { input: string; expected: string }
export interface PyCaseResult { input: string; expected: string; actual: string; passed: boolean }

const WORKER_SOURCE = `
let pyodide = null;
let ready = null;
function init() {
  if (!ready) {
    importScripts('${PYODIDE_BASE}pyodide.js');
    ready = loadPyodide({ indexURL: '${PYODIDE_BASE}' }).then(p => { pyodide = p; });
  }
  return ready;
}
self.onmessage = async (e) => {
  const { id, type, code, stdin } = e.data;
  try {
    await init();
    if (type === 'init') { self.postMessage({ id, ok: true }); return; }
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

interface RunResult { ok: boolean; stdout: string; error?: string; fatal?: boolean; timedOut?: boolean }

// Runs are serialised: a timeout terminates the shared worker, which must never cut off another run.
let queue: Promise<unknown> = Promise.resolve();
function runOnce(type: 'init' | 'run', code: string, stdin: string, timeoutMs: number): Promise<RunResult> {
  const next = queue.then(() => runNow(type, code, stdin, timeoutMs));
  queue = next.catch(() => undefined);
  return next;
}

function runNow(type: 'init' | 'run', code: string, stdin: string, timeoutMs: number): Promise<RunResult> {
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
      resolve({ ok: !!e.data.ok, stdout: e.data.stdout || '', error: e.data.error, fatal: e.data.fatal });
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, type, code, stdin });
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
