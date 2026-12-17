#!/usr/bin/env node
// Verifies a Python exam end to end, outside the browser.
//
//   npm install --no-save pyodide@0.27.7     (one-off; not a project dependency)
//   node scripts/verify-python-exam.mjs [exam.json] [answers.py]
//
// It runs every coding question's model answer through the SAME comparison helper the portal uses
// (lifted straight out of src/utils/pythonRunner.ts, so the two can never drift), then runs each
// empty codeTemplate and checks every test fails. Exits non-zero if anything is wrong.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { loadPyodide } from 'pyodide';

// In Node the core must come from the installed package (it is imported as a module),
// while the wheels are pulled from the same CDN the browser uses.
const localIndexUrl = dirname(createRequire(import.meta.url).resolve('pyodide/package.json')) + '/';

const PYODIDE_VERSION = '0.27.7';
const CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

const examPath = process.argv[2] || 'numpy_pandas_matplotlib_exam.json';
const answersPath = process.argv[3] || 'numpy_pandas_matplotlib_answers.py';

const g = (s) => `\x1b[32m${s}\x1b[0m`;
const r = (s) => `\x1b[31m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

/** The one source of truth for how a test case is judged. */
function helperFromRunner() {
  const src = readFileSync('src/utils/pythonRunner.ts', 'utf8');
  const m = /const HELPER_PY = String\.raw`([\s\S]*?)`;\n/.exec(src);
  if (!m) throw new Error('Could not find HELPER_PY in src/utils/pythonRunner.ts');
  return m[1];
}

/** Packages the exam needs, using the same rule as the portal. */
function packagesFor(text) {
  const map = { numpy: 'numpy', pandas: 'pandas', matplotlib: 'matplotlib', scipy: 'scipy', sklearn: 'scikit-learn' };
  const out = new Set();
  for (const [mod, pkg] of Object.entries(map)) {
    if (new RegExp(`(^|\\n)\\s*(import|from)\\s+${mod}\\b`).test(text) || new RegExp(`\\b${mod}\\.`).test(text)) out.add(pkg);
  }
  return [...out];
}

const exam = JSON.parse(readFileSync(examPath, 'utf8'));
const coding = exam.questions.filter(q => q.type === 'coding' && (q.testCases?.length || 0) > 0);
const blocks = readFileSync(answersPath, 'utf8').split(/^# ===== Coding Question \d+\s*$/m).slice(1).map(b => b.trim());

if (blocks.length !== coding.length) {
  console.error(r(`Answer blocks (${blocks.length}) do not match coding questions (${coding.length}).`));
  process.exit(1);
}

const packages = packagesFor(coding.map(q => `${q.codeTemplate}\n${q.questionText}`).join('\n'));
console.log(`Exam: ${exam.title}`);
console.log(`${coding.length} coding questions, ${coding.reduce((a, q) => a + q.testCases.length, 0)} test cases`);
console.log(`Packages: ${packages.join(', ') || '(none)'}\n`);

const t0 = Date.now();
const py = await loadPyodide({ indexURL: localIndexUrl, packageBaseUrl: CDN });
if (packages.length) await py.loadPackage(packages);
py.runPython(helperFromRunner());
console.log(dim(`Python environment ready in ${((Date.now() - t0) / 1000).toFixed(1)}s\n`));

const call = py.globals.get('__exam_call');
const entryOf = (tpl) => (/^\s*def\s+([A-Za-z_]\w*)\s*\(/m.exec(tpl || '') || [])[1];
const header = (tpl) => (tpl.includes('\ndef ') ? tpl.slice(0, tpl.indexOf('\ndef ')) : '');

function run(code, q) {
  const entry = entryOf(q.codeTemplate);
  return q.testCases.map(tc => {
    const forb = py.toPy(q.forbiddenCalls || []);
    const res = call(code, entry, tc.input, tc.expected, forb);
    const [status, actual, passed] = res.toJs();
    res.destroy(); forb.destroy();
    return { status, actual, passed, tc };
  });
}

let pass = 0, total = 0, failures = 0;
console.log('--- model answers (every test must PASS) ---');
coding.forEach((q, i) => {
  const code = `${header(q.codeTemplate)}\n\n${blocks[i]}\n`;
  const results = run(code, q);
  results.forEach((res, k) => {
    total++;
    if (res.passed) { pass++; console.log(`  ${g('PASSED')}  Q${i + 1} ${q.id} case ${k + 1}`); }
    else {
      failures++;
      console.log(`  ${r('FAILED')}  Q${i + 1} ${q.id} case ${k + 1}`);
      console.log(dim(`           input:    ${res.tc.input.slice(0, 100)}`));
      console.log(dim(`           expected: ${res.tc.expected.slice(0, 100)}`));
      console.log(dim(`           returned: ${String(res.actual).slice(0, 100)}`));
    }
  });
});
console.log(`\nModel answers: ${pass}/${total} passed\n`);

let wrongPassed = 0;
console.log('--- empty templates (every test must FAIL) ---');
coding.forEach((q, i) => {
  const results = run(q.codeTemplate, q);
  const passedCount = results.filter(x => x.passed).length;
  if (passedCount > 0) {
    wrongPassed += passedCount;
    console.log(`  ${r('PROBLEM')} Q${i + 1} ${q.id}: ${passedCount} test(s) passed on the empty template`);
  } else {
    console.log(`  ${g('ok')}      Q${i + 1} ${q.id}: 0/${results.length} passed ${dim(`(returns ${String(results[0].actual).slice(0, 20)})`)}`);
  }
});

call.destroy();
console.log('');
const ok = failures === 0 && wrongPassed === 0;
console.log(ok
  ? g(`ALL GOOD - ${pass}/${total} model-answer tests passed, and no empty template scored.`)
  : r(`PROBLEMS - ${failures} model-answer failure(s), ${wrongPassed} empty-template pass(es).`));
process.exit(ok ? 0 : 1);
