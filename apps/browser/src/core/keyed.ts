/** Save the answers of a keyed form as one draft for each key. */
import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { OwnerDraft } from '@humagent/contracts/owner';
import type { Context, ObjectValue, Summary } from '@humagent/contracts/review';
import { cloneJson, formTool } from '@humagent/shared';

import type { DraftSaveQueue, Save, SaveBase } from './draft-save-queue';
import { type OwnerSession, staleDraft } from './session';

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
interface KeyedCapture {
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

type DraftReference = OwnerInput<'removeDraft'>;

function reference({ id, draftVersion: version }: OwnerDraft): DraftReference {
  return { id, version };
}

export interface KeyedSaves {
  readonly session: OwnerSession;
  readonly draftSaves: DraftSaveQueue;
  /** The last input event of each key. */
  readonly inputs: Map<string, KeyedInput>;
  readonly bases: Map<string, SaveBase<DraftReference | undefined>>;
}

export function keyedSaves(
  session: OwnerSession,
  draftSaves: DraftSaveQueue,
): KeyedSaves {
  return { session, draftSaves, inputs: new Map(), bases: new Map() };
}

function baseFor({ bases }: KeyedSaves, key: string) {
  let base = bases.get(key);
  if (!base) {
    base = { value: undefined };
    bases.set(key, base);
  }
  return base;
}

/** Pair restored form answers with the draft that supplied them. */
export function restoreKeyed(
  saves: KeyedSaves,
  key: string,
  draft: OwnerDraft,
) {
  baseFor(saves, key).value = reference(draft);
}

function adoptKeyed(saves: KeyedSaves, key: string) {
  const artifact = saves.session.snapshot()?.artifact;
  const draft = artifact?.pending.find(
    (draft) =>
      draft.key === key &&
      draft.tool === FORM_TOOL &&
      draft.context.source.kind === artifact.source.kind &&
      draft.context.source.value === artifact.source.value,
  );
  baseFor(saves, key).value = draft && reference(draft);
}

export function consumeKeyed(
  { bases }: KeyedSaves,
  consumed: readonly DraftReference[],
) {
  const versions = new Map(consumed.map(({ id, version }) => [id, version]));
  for (const base of bases.values()) {
    const draft = base.value;
    if (draft && versions.get(draft.id) === draft.version)
      base.value = undefined;
  }
}

function keyedSave(
  saves: KeyedSaves,
  key: string,
  { type, target, answers, comment, context }: KeyedCapture,
  base: SaveBase<DraftReference | undefined>,
): Save | undefined {
  const { session, inputs } = saves;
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
  return async (current) => {
    if (!key.trim()) throw new Error('The form needs a key.');
    if (answers.error) throw new Error(answers.error);
    const input = {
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
    };
    try {
      const reply = await session.saveDraft(
        () => ({ ...input, ...(base.value ? { previous: base.value } : {}) }),
        current,
      );
      const saved = reply?.artifact.pending.find(
        ({ id }) => id === reply.reviewId,
      );
      if (saved) base.value = reference(saved);
    } catch (cause) {
      if (staleDraft(cause)) adoptKeyed(saves, key);
      throw cause;
    }
  };
}

/** Queue a keyed save. `capture` reads the answers after earlier saves start. */
export function submitKeyed(
  saves: KeyedSaves,
  key: string,
  capture: () => Promise<KeyedCapture | undefined>,
) {
  const base = baseFor(saves, key);
  return saves.draftSaves.enqueue(key, async () => {
    const captured = await capture();
    return captured && keyedSave(saves, key, captured, base);
  });
}

export async function removeKeyed(
  saves: KeyedSaves,
  draft: OwnerDraft,
  page: string,
  reset: (key: string, page: string) => void,
) {
  const previous = reference(draft);
  const key =
    draft.tool === FORM_TOOL && draft.context.page === page
      ? draft.key
      : undefined;
  if (key === undefined) {
    await saves.session.removeDraft(previous);
    consumeKeyed(saves, [previous]);
    return;
  }
  await saves.draftSaves.exclusive(key, async (discard) => {
    try {
      await saves.session.removeDraft(previous);
    } catch (cause) {
      if (staleDraft(cause)) adoptKeyed(saves, key);
      throw cause;
    }
    discard();
    saves.inputs.delete(key);
    saves.bases.delete(key);
    reset(key, page);
  });
}
