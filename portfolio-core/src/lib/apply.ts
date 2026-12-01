import { SPELLING } from './region';
import { ts } from './i18n';

/**
 * What a manual application needs on one screen: the form's questions, the
 * answers the record already holds, and the prompt that drafts the rest.
 * Pure, so the route stays thin and the test needs no server.
 */

export interface ApplyQuestion {
  label: string;
  required: boolean;
  kind: 'text' | 'textarea' | 'file' | 'select';
  /** Choices for a `select`. The owner picks; nothing is drafted for it. */
  options?: string[];
}

/** A Greenhouse `?questions=true` payload, tolerated field by field. */
export function coerceQuestions(raw: unknown): ApplyQuestion[] {
  const list = (raw as { questions?: unknown })?.questions;
  if (!Array.isArray(list)) return [];
  const out: ApplyQuestion[] = [];
  for (const item of list.slice(0, 60)) {
    const q = (item ?? {}) as Record<string, unknown>;
    const label = typeof q.label === 'string' ? q.label.replace(/<[^>]*>/g, '').trim() : '';
    const field = (Array.isArray(q.fields) ? q.fields[0] : null) as Record<string, unknown> | null;
    const type = typeof field?.type === 'string' ? field.type : '';
    if (!label || !type) continue;
    const kind = type === 'textarea' ? 'textarea' : type === 'input_file' ? 'file' : type.startsWith('multi_value') ? 'select' : 'text';
    const options =
      kind === 'select' && Array.isArray(field?.values)
        ? (field!.values as { label?: unknown }[]).map((v) => String(v?.label ?? '')).filter(Boolean).slice(0, 40)
        : undefined;
    out.push({ label, required: q.required === true, kind, ...(options ? { options } : {}) });
  }
  return out;
}

export interface StandardAnswer {
  label: string;
  value: string;
}

/** The answers a form keeps asking, read straight from the record. Missing ones are left out. */
export function standardAnswers(contact: Record<string, unknown> | null | undefined): StandardAnswer[] {
  const c = contact ?? {};
  const get = (k: string): string => {
    const v = c[k];
    return (typeof v === 'string' ? v : ts(v as Record<string, string> | undefined, 'en')).trim();
  };
  const name = [get('firstName'), get('lastName')].filter(Boolean).join(' ');
  const rows: [string, string][] = [
    ['Full name', name],
    ['Email', get('email')],
    ['Phone', get('phone')],
    ['Notice period', get('noticePeriod')],
    ['Work authorisation', get('workAuthorisation')],
    // Verbatim: the qualifier ("negotiable", "London weighted") is part of the answer.
    ['Salary expectation', get('salaryExpectation')],
    ['LinkedIn', get('linkedin')],
    ['GitHub', get('github')],
  ];
  return rows.filter(([, value]) => value).map(([label, value]) => ({ label, value }));
}

/** One call drafts every free-text question. `rules` is the shared no-dash and no-unsupported-claims text. */
export function answersPrompt(
  questions: ApplyQuestion[],
  ctx: { company: string; role: string; jobAd: string; source: unknown; rules: string },
): string {
  return `You draft answers to an employer's application form questions, for one applicant.

ABSOLUTE RULES
1. Every factual claim must be supported by SOURCE_DATA. Never invent a project, employer, figure, date or qualification.
2. Return ONLY JSON: {"answers":[{"label":"<question label exactly as given>","answer":"<text>"}]}, one entry per question.
3. ${SPELLING}. First person, plain and direct, 60 to 150 words per answer, no filler, no "I am passionate about".
4. If SOURCE_DATA has nothing to answer a question honestly, answer with an empty string.
${ctx.rules}

SOURCE_DATA
${JSON.stringify(ctx.source)}

TARGET
Company: ${ctx.company || '(not supplied)'}
Job title: ${ctx.role || '(not supplied)'}

JOB_ADVERT
"""
${ctx.jobAd.slice(0, 12_000)}
"""

QUESTIONS
${JSON.stringify(questions.map((q) => q.label))}`;
}

/** The model's reply as `{label, answer}` pairs for the labels asked, nothing else. */
export function coerceAnswers(raw: unknown, questions: ApplyQuestion[]): { label: string; answer: string }[] {
  const list = (raw as { answers?: unknown })?.answers;
  if (!Array.isArray(list)) return [];
  // Matched loosely (case, curly quotes, spacing) and reported under the label as asked.
  const norm = (t: string) => t.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  const asked = new Map(questions.map((q) => [norm(q.label), q.label]));
  return list
    .map((a: { label?: unknown; answer?: unknown }) => ({
      label: asked.get(norm(String(a?.label ?? ''))) ?? '',
      answer: String(a?.answer ?? '').trim().slice(0, 2000),
    }))
    .filter((a) => a.label && a.answer);
}
