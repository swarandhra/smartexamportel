// reportExport.ts - builds the Student Results CSV.
// Beyond marks and violations it carries the Integrity Report (violation log, webcam audits,
// submitted answers) and a coding section showing how many test cases each student passed
// per coding question, re-run with the same graders the exam used.
import type { Exam, Result, Violation } from './db';
import { codingQuestions, gradeCodingAnswer, preparePythonGrading } from './codeGrading';
import type { CaseScore } from './codeGrading';

/** Columns that were already in the CSV. */
export const BASE_HEADERS = [
  'Student Name', 'Roll Number', 'Exam Name', 'Date', 'Start Time', 'End Time',
  'Total Questions', 'Correct Answers', 'Wrong Answers', 'Marks Obtained', 'Total Marks',
  'Percentage', 'Pass/Fail', 'Time Taken', 'Camera Violations',
  'Microphone Violations', 'Full Screen Violations', 'Tab Switches', 'Total Violations',
];

/** Integrity Report columns. */
export const INTEGRITY_HEADERS = [
  'Integrity Status', 'Violation Types', 'Violation Log', 'Webcam Captures', 'Capture Times',
  'Questions Answered', 'Submitted Answers',
];

export function baseValues(r: Result): (string | number)[] {
  return [
    r.studentName, r.rollNumber, r.examName, r.date, r.startTime, r.endTime,
    r.totalQuestions, r.correctAnswers, r.wrongAnswers, r.marksObtained, r.totalMarks,
    (r.percentage ?? 0).toFixed(1) + '%', r.status, r.timeTaken,
    r.cameraViolations, r.microphoneViolations, r.fullscreenViolations, r.tabSwitchingCount, r.totalViolations,
  ];
}

const log = (r: Result): Violation[] => (Array.isArray(r.violationLog) ? r.violationLog : []);
const caps = (r: Result) => (Array.isArray(r.cameraCaptures) ? r.cameraCaptures : []);
const answerPairs = (r: Result): [string, string][] =>
  r.answers && typeof r.answers === 'object' ? Object.entries(r.answers).map(([k, v]) => [k, String(v ?? '')]) : [];

/** "Tab Switch x2, Looking Away x1" */
function violationTypes(r: Result): string {
  const counts = new Map<string, number>();
  for (const v of log(r)) counts.set(v.type, (counts.get(v.type) || 0) + 1);
  return [...counts.entries()].map(([t, n]) => `${t} x${n}`).join(', ');
}

/** One entry per violation, flattened so it stays inside a single CSV cell. */
function violationLogText(r: Result): string {
  return log(r)
    .map(v => {
      const warn = v.warningNumber ? ` (warning ${v.warningNumber})` : '';
      const detail = v.details ? `: ${v.details}` : '';
      return `${v.time} - ${v.type}${warn}${detail}`;
    })
    .join(' | ');
}

const oneLine = (s: string) => s.replace(/\r/g, '').replace(/\n/g, ' ⏎ ');

export function integrityValues(r: Result): (string | number)[] {
  const answers = answerPairs(r);
  return [
    log(r).length === 0 ? 'Clean - no violations detected' : `${log(r).length} event(s) logged`,
    violationTypes(r),
    violationLogText(r),
    caps(r).length,
    caps(r).map(c => c.timestamp).join(' | '),
    answers.length,
    answers.map(([q, a]) => `${q} = ${oneLine(a)}`).join(' | '),
  ];
}

/** First line of the question text, short enough to sit in a header or summary cell. */
function shortTitle(text: string): string {
  const first = (text || '').split('\n').find(l => l.trim()) || 'Coding question';
  return first.trim().slice(0, 48);
}

const verdict = (s: CaseScore) =>
  s.error ? `NOT GRADED (${s.error})`
    : !s.attempted ? 'not attempted'
    : s.passed === s.total ? 'all passed'
    : s.passed === 0 ? 'none passed'
    : 'partial';

// ─── CSV ─────────────────────────────────────────────────────────────────────
/**
 * Re-runs every student's coding answers, so this is async and can take a while for a
 * large class. `onProgress` reports students completed.
 */
export async function buildResultsCsv(
  results: Result[],
  exams: Exam[] = [],
  onProgress?: (done: number, total: number) => void
): Promise<string> {
  const sorted = [...results].sort((a, b) => b.marksObtained - a.marksObtained);
  const examById = new Map(exams.map(e => [e.id, e]));

  // How many coding-question column pairs the sheet needs.
  let maxCoding = 0;
  for (const r of sorted) maxCoding = Math.max(maxCoding, codingQuestions(examById.get(r.examId)).length);

  // Load the Python engine before grading anybody: a half-loaded engine would mark a whole class zero.
  if (maxCoding > 0) {
    const allCoding = exams.flatMap(e => codingQuestions(e));
    if (!(await preparePythonGrading(allCoding))) {
      throw new Error('the Python engine could not load, so coding test cases cannot be scored. Check the internet connection and try again.');
    }
  }

  const codingHeaders: string[] = [];
  if (maxCoding > 0) {
    codingHeaders.push('Coding Tests Passed', 'Coding Tests Total', 'Coding Summary');
    for (let i = 1; i <= maxCoding; i++) {
      codingHeaders.push(`Code Q${i} Question`, `Code Q${i} Tests Passed`, `Code Q${i} Tests Total`, `Code Q${i} Result`);
    }
  }

  const rows: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    const values: (string | number)[] = [...baseValues(r), ...integrityValues(r)];

    if (maxCoding > 0) {
      const qs = codingQuestions(examById.get(r.examId));
      const scores: CaseScore[] = [];
      for (const q of qs) scores.push(await gradeCodingAnswer(q, r.answers?.[q.id]));

      const passed = scores.reduce((a, s) => a + s.passed, 0);
      const total = scores.reduce((a, s) => a + s.total, 0);
      const summary = qs
        .map((q, k) => `Q${k + 1} ${shortTitle(q.questionText)}: ${scores[k].passed}/${scores[k].total} ${verdict(scores[k])}`)
        .join(' | ');

      values.push(qs.length ? passed : '', qs.length ? total : '', summary);
      for (let k = 0; k < maxCoding; k++) {
        if (k < qs.length) {
          values.push(shortTitle(qs[k].questionText), scores[k].passed, scores[k].total, verdict(scores[k]));
        } else {
          values.push('', '', '', '');
        }
      }
    }

    const quote = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    rows.push(values.map(quote).join(','));
    onProgress?.(i + 1, sorted.length);
  }

  return [[...BASE_HEADERS, ...INTEGRITY_HEADERS, ...codingHeaders].join(','), ...rows].join('\n');
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
