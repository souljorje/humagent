/** Save the answers of a keyed form as one draft for each key. */
import {
  cloneJson,
  formTool,
  type ObjectValue,
} from '@humagent/contracts/values';
import type { Context, Summary } from '@humagent/contracts/values';

import type { DraftSaveQueue, Save } from './draft-save-queue';
import type { OwnerSession } from './session';

/** The tool of the draft that a page form saves. */
export const FORM_TOOL = formTool.id;

/** The limits of a form summary: the length of each text and the number of items. */
export const SUMMARY_LIMITS = { text: 500, items: 100 } as const;

/** Shorten a summary text to its limit. */
export function clipText(value: string) {
  return value.length > SUMMARY_LIMITS.text
    ? `${value.slice(0, SUMMARY_LIMITS.text - 1)}…`
    : value;
}

interface KeyedAnswers {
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
  readonly draftSaves: DraftSaveQueue;
  /** The last input event of each key. */
  readonly inputs: Map<string, KeyedInput>;
}

export function keyedSaves(
  session: OwnerSession,
  draftSaves: DraftSaveQueue,
): KeyedSaves {
  return { session, draftSaves, inputs: new Map() };
}

/** Save the answers of a key. Resolve to the review ID, or to nothing when a later save replaced this one. */
async function saveDraft(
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
  const summary: Summary = {
    title: answers.title,
    items: answers.items,
    ...(comment ? { comment } : {}),
  };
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
  return saves.draftSaves.enqueue(key, async () => {
    const captured = await capture();
    return captured && keyedSave(saves, key, captured);
  });
}

export function removeKeyed(
  saves: KeyedSaves,
  id: string,
  page: string,
  reset: (key: string, page: string) => void,
) {
  const draft = saves.session
    .snapshot()
    ?.artifact.pending.find((item) => item.id === id);
  const key =
    draft?.tool === FORM_TOOL && draft.context.page === page
      ? draft.key
      : undefined;
  if (key === undefined) return saves.session.removeDraft(id);
  return saves.draftSaves.exclusive(key, async (discard) => {
    if (!(await saves.session.removeDraft(id))) return false;
    discard();
    saves.inputs.delete(key);
    reset(key, page);
    return true;
  });
}
