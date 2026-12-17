// codeGrading.ts - re-runs a student's coding answer against the question's test cases.
// The Java/JS path mirrors the scoring loop in ExamEngine exactly, and the Python path uses the
// same runner the exam uses, so a report shows the same pass counts the exam graded with.
import type { Exam, Question } from './db';
import { transpileJavaToJS, extractMethodName, runTestCase } from './javaTranspiler';
import { runPythonFunctionTests, warmUpPython, setPythonPackages, packagesForSource } from './pythonRunner';

export interface CaseScore { passed: number; total: number; attempted: boolean; error?: string }

export const isPythonQuestion = (q: Question) =>
  q.codingLanguage === 'python' && (q.type === 'coding' || q.type === 'practical-java');

/** Coding questions that actually have test cases, in the order they appear in the exam. */
export function codingQuestions(exam: Exam | undefined): Question[] {
  if (!exam) return [];
  return exam.questions.filter(
    q => (q.type === 'coding' || q.type === 'practical-java') && (q.testCases?.length || 0) > 0
  );
}

function gradeJava(q: Question, userCode: string): number {
  let passCount = 0;
  q.testCases?.forEach(tc => {
    let rawInput = tc.input.trim();
    if (!rawInput.startsWith('"') && !rawInput.startsWith("'")) {
      rawInput = `"${rawInput}"`;
    }
    const codeToTranspile = userCode.replace(/String\s+s\s*=\s*(["'])(.*?)\1\s*;/g, `String s = ${rawInput};`);

    let transpiledJS = '';
    try {
      transpiledJS = transpileJavaToJS(codeToTranspile);
    } catch { /* a compile failure just fails the case */ }

    if (transpiledJS) {
      const methodName = extractMethodName(transpiledJS);
      if (methodName) {
        const { actual, error } = runTestCase(transpiledJS, methodName, tc.input);
        if (!error) {
          const actualClean = actual.replace(/"/g, '').trim().replace(/\s+/g, '');
          const expectedClean = tc.expected.trim().replace(/\s+/g, '').replace(/"/g, '');
          if (actualClean === expectedClean) passCount++;
        }
      }
    }
  });
  return passCount;
}

/**
 * Loads the Python engine once up front. Bulk grading must not start without it: every student
 * would silently score zero. Returns false if it cannot load.
 */
export async function preparePythonGrading(questions: Question[]): Promise<boolean> {
  const pyQs = questions.filter(isPythonQuestion);
  if (pyQs.length === 0) return true;
  setPythonPackages(packagesForSource(pyQs.flatMap(q => [q.codeTemplate, q.questionText])));
  return warmUpPython();
}

/** Runs one student's answer for one coding question. */
export async function gradeCodingAnswer(q: Question, answer: string | undefined): Promise<CaseScore> {
  const total = q.testCases?.length || 0;
  const attempted = answer !== undefined && answer !== null && answer.trim() !== '' && answer !== q.codeTemplate;
  if (total === 0) return { passed: 0, total: 0, attempted };
  // An untouched question scores zero anyway, so don't spend a Python run on the starter template.
  if (!attempted) return { passed: 0, total, attempted };
  const code = answer ?? q.codeTemplate ?? '';
  try {
    if (isPythonQuestion(q)) {
      const res = await runPythonFunctionTests(code, q.codeTemplate, q.testCases || [], {
        forbidden: q.forbiddenCalls,
        timeoutMs: 4000,
      });
      // Distinguish "the engine died" from "the student failed", so a report never shows a false zero.
      if (res.length > 0 && res.every(x => /Python engine could not (load|restart)/.test(x.actual))) {
        return { passed: 0, total, attempted, error: 'python engine unavailable' };
      }
      return { passed: res.filter(r => r.passed).length, total, attempted };
    }
    return { passed: gradeJava(q, code), total, attempted };
  } catch (e: any) {
    return { passed: 0, total, attempted, error: e?.message || 'grading failed' };
  }
}
