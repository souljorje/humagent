/** Save the answers of a keyed form as one draft for each key. */
import type { Context, Summary } from '@/session';
import { cloneJson, type ObjectValue } from '@/shared/json';

import type { OwnerSession } from './session';
import type { Save, Submissions } from './submissions';

/** The tool of the draft that a page form saves. */
export const FORM_TOOL = 'form';

/** The limits of a form summary: the length of each text and the number of items. */
export const SUMMARY_LIMITS = { text: 500, items: 100 } as const;

/** Shorten a summary text to its limit. */
export function clipText(value: string) {
  return value.length > SUMMARY_LIMITS.text
    ? `${value.slice(0, SUMMARY_LIMITS.text - 1)}…`
    : value;
}

export interface KeyedAnswers {
  readonly values: ObjectValue;
  /** The number of saved values of each multiple select, by field name. */
  readonly partitions?: Record<string, number[]>;
  readonly error?: string;
  readonly title: string;
  readonly items: Summary['items'];
}

/** The answers that one page event captured. */
export interface KeyedCapture {
  readonly type: string;
  readonly target: EventTarget | null;
  readonly answers: KeyedAnswers;
  readonly comment?: string;
  readonly context: Context;
}

interface KeyedInput {
  readonly target: EventTarget | null;
  readonly fingerprint: string;
}

export interface KeyedSaves {
  readonly session: OwnerSession;
  readonly submissions: Submissions;
  /** The last input event of each key. */
  readonly inputs: Map<string, KeyedInput>;
}

export function keyedSaves(
  session: OwnerSession,
  submissions: Submissions,
): KeyedSaves {
  return { session, submissions, inputs: new Map() };
}

export function formSummary(answers: KeyedAnswers, comment?: string): Summary {
  return {
    title: answers.title,
    items: answers.items,
    ...(comment ? { comment } : {}),
  };
}

/** Save the answers of a key. Resolve to the review ID, or to nothing when a later save replaced this one. */
export async function saveDraft(
  session: OwnerSession,
  key: string,
  answers: KeyedAnswers,
  summary: Summary,
  context: Context,
  current: () => boolean,
) {
  if (!key.trim()) throw new Error('The form needs a key.');
  if (answers.error) throw new Error(answers.error);
  for (let active = session.writing(); active; active = session.writing())
    await active;
  if (!current()) return;
  return session.saveDraft({
    key,
    ...(answers.partitions
      ? { local: cloneJson({ formPartitions: answers.partitions }) }
      : {}),
    review: {
      data: cloneJson(answers.values),
      summary,
      changes: [],
      targets: [],
      tool: FORM_TOOL,
      context,
    },
  });
}

function keyedSave(
  { session, inputs }: KeyedSaves,
  key: string,
  { type, target, answers, comment, context }: KeyedCapture,
): Save | undefined {
  const summary = formSummary(answers, comment);
  const fingerprint = JSON.stringify([
    answers.values,
    answers.partitions,
    summary,
  ]);
  const previous = inputs.get(key);
  inputs.delete(key);
  // An unchanged blur keeps the result of its input, including a refusal.
  if (
    type === 'change' &&
    previous?.target === target &&
    previous.fingerprint === fingerprint
  )
    return;
  if (type === 'input' || type === 'compositionend')
    inputs.set(key, { target, fingerprint });
  return async (current) =>
    (await saveDraft(session, key, answers, summary, context, current)) !==
    undefined;
}

/** Queue a keyed save. `capture` reads the answers after earlier saves start. */
export function submitKeyed(
  saves: KeyedSaves,
  key: string,
  capture: () => Promise<KeyedCapture | undefined>,
) {
  return saves.submissions.submit(key, async () => {
    const captured = await capture();
    return captured && keyedSave(saves, key, captured);
  });
}
