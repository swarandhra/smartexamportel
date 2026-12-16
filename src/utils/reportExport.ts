// reportExport.ts - puts the Integrity Report into the downloadable reports.
// The CSV gets the integrity data as extra flattened columns; the Excel export keeps the same
// rows and adds a link at the end of each one that opens that student's full report on its own sheet.
import type { Result, Violation } from './db';
import { buildXlsx, downloadBlob, safeSheetName } from './xlsx';
import type { Cell, Sheet } from './xlsx';

/** Columns shared by both exports (everything that was already in the CSV). */
export const BASE_HEADERS = [
  'Student Name', 'Roll Number', 'Exam Name', 'Date', 'Start Time', 'End Time',
  'Total Questions', 'Correct Answers', 'Wrong Answers', 'Marks Obtained', 'Total Marks',
  'Percentage', 'Pass/Fail', 'Time Taken', 'Camera Violations',
  'Microphone Violations', 'Full Screen Violations', 'Tab Switches', 'Total Violations',
];

/** Integrity Report columns, appended to the CSV. */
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

/** One line per violation, flattened so it stays inside a single CSV cell. */
function violationLogText(r: Result, sep = ' | '): string {
  return log(r)
    .map(v => {
      const warn = v.warningNumber ? ` (warning ${v.warningNumber})` : '';
      const detail = v.details ? `: ${v.details}` : '';
      return `${v.time} - ${v.type}${warn}${detail}`;
    })
    .join(sep);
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

// ─── CSV ─────────────────────────────────────────────────────────────────────
export function buildResultsCsv(results: Result[]): string {
  const sorted = [...results].sort((a, b) => b.marksObtained - a.marksObtained);
  const headers = [...BASE_HEADERS, ...INTEGRITY_HEADERS];
  const quote = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [
    headers.join(','),
    ...sorted.map(r => [...baseValues(r), ...integrityValues(r)].map(quote).join(',')),
  ].join('\n');
}

// ─── Excel ───────────────────────────────────────────────────────────────────
function reportSheet(r: Result, name: string): Sheet {
  const rows: Cell[][] = [];
  const h = (t: string) => rows.push([{ text: t, bold: true }]);
  const kv = (k: string, v: string | number) => rows.push([{ text: k, bold: true }, String(v ?? '')]);

  rows.push([{ text: `Integrity Report - ${r.studentName} (${r.rollNumber})`, bold: true }]);
  rows.push([{ link: '<- Back to Summary', sheet: 'Summary' }]);
  rows.push([]);

  h('Attempt summary');
  kv('Exam', r.examName);
  kv('Completion date', r.date);
  kv('Start time', r.startTime);
  kv('End time', r.endTime);
  kv('Time taken', r.timeTaken);
  kv('Final score', `${r.marksObtained} / ${r.totalMarks} (${(r.percentage ?? 0).toFixed(1)}%)`);
  kv('Status', r.status);
  rows.push([]);

  h('Violation counts');
  kv('Camera', r.cameraViolations);
  kv('Microphone / voice', r.microphoneViolations);
  kv('Full screen exits', r.fullscreenViolations);
  kv('Tab switches', r.tabSwitchingCount);
  kv('Total violations', r.totalViolations);
  rows.push([]);

  const vlog = log(r);
  h(`Anti-cheating log (${vlog.length})`);
  if (vlog.length === 0) {
    rows.push(['Perfect integrity. No browser violations detected.']);
  } else {
    rows.push([
      { text: 'Time', bold: true }, { text: 'Violation type', bold: true },
      { text: 'Warning #', bold: true }, { text: 'Details', bold: true },
    ]);
    for (const v of vlog) rows.push([v.time, v.type, v.warningNumber ?? '-', { text: v.details || '', wrap: true }]);
  }
  rows.push([]);

  const snaps = caps(r);
  h(`Webcam audits (${snaps.length})`);
  if (snaps.length === 0) rows.push(['No webcam captures stored for this attempt.']);
  else snaps.forEach((c, i) => rows.push([`Capture ${i + 1}`, c.timestamp]));
  rows.push([]);

  const answers = answerPairs(r);
  h(`Submitted answers (${answers.length})`);
  if (answers.length === 0) {
    rows.push(['No answers recorded.']);
  } else {
    rows.push([{ text: 'Question ID', bold: true }, { text: 'Answer', bold: true }]);
    for (const [q, a] of answers) rows.push([q, { text: a, wrap: true }]);
  }

  return { name, cols: [22, 70, 12, 40], rows };
}

export function downloadResultsExcel(results: Result[], examName = 'All_Exams'): void {
  if (results.length === 0) return;
  const sorted = [...results].sort((a, b) => b.marksObtained - a.marksObtained);

  const taken = new Set<string>(['summary']);
  const sheetNames = sorted.map(r => safeSheetName(`${r.rollNumber} ${r.studentName}`, taken));

  const summary: Sheet = {
    name: 'Summary',
    cols: [22, 14, 28, 12, 11, 11, 9, 9, 9, 9, 9, 10, 9, 12, 9, 9, 9, 9, 9, 18],
    rows: [
      [...BASE_HEADERS, 'Integrity Report'].map(t => ({ text: t, bold: true })),
      ...sorted.map((r, i) => [
        ...baseValues(r),
        { link: log(r).length === 0 ? 'Open report (clean)' : `Open report (${log(r).length})`, sheet: sheetNames[i] },
      ] as Cell[]),
    ],
  };

  const sheets = [summary, ...sorted.map((r, i) => reportSheet(r, sheetNames[i]))];
  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlob(buildXlsx(sheets), `Smart_Exam_${examName.replace(/\s+/g, '_')}_Results_${stamp}.xlsx`);
}
