import { errorMessage } from '@humagent/contracts/values';
import type { SavedReview } from '@humagent/contracts/values';

import type { Page, SelectionContext } from '#workspace/page/page';
import type { ChangeInput, DraftInput, Plugin } from '#workspace/plugin-api';
import type { ReviewIngress } from '#workspace/reviews';
import type { Signal } from '#workspace/signal';

import { type KeyedSaves, removeKeyed } from './keyed';
import { type OwnerSession, type OwnerState, writeBlock } from './session';

/** Save refuses a selection whose targets no longer resolve. */
export const TARGET_UNAVAILABLE =
  'Target unavailable. Cancel this edit and inspect the page.';

export function changeInput({
  id,
  type,
  target,
  value,
  oldValue,
}: ChangeInput): ChangeInput {
  return {
    id,
    type,
    target,
    value,
    ...(oldValue === undefined ? {} : { oldValue }),
  };
}

export interface DraftController {
  readonly session: OwnerSession;
  readonly page: Page;
  readonly ingress: ReviewIngress;
  readonly saves: KeyedSaves;
  readonly discard: (key: string, page: string) => void;
}

export interface DraftEditor {
  readonly plugin: Plugin;
  readonly draft?: SavedReview;
  readonly relatedTo?: string;
  readonly error: Signal<string>;
  submitting?: boolean;
  deleting?: boolean;
}

interface EditorInput {
  readonly active: () => DraftEditor | undefined;
  readonly selection: () => SelectionContext | undefined;
  readonly comment: () => string;
  readonly data: () => DraftInput['data'];
  readonly freeze: () => () => void;
  readonly close: () => void;
}

export const busy = (editor: DraftEditor) =>
  !!(editor.submitting || editor.deleting);

export function draftIsPending(session: OwnerState, { draft }: DraftEditor) {
  return (
    !draft ||
    session.snapshot()?.session.pending.some(({ id }) => id === draft.id)
  );
}

export function confirmBlock(
  session: OwnerState,
  selection?: SelectionContext,
) {
  return (
    writeBlock(session) ??
    (selection?.invalidated ? TARGET_UNAVAILABLE : undefined)
  );
}

function saveDraft(
  { session, page, ingress }: DraftController,
  plugin: Plugin,
  input: DraftInput,
  selection: SelectionContext | undefined,
  draft?: SavedReview,
  relatedTo?: string,
) {
  if (!selection || !page.resolveSelections(selection))
    throw new Error(TARGET_UNAVAILABLE);
  const { context, selections } = selection;
  const changes = input.changes ?? draft?.changes.map(changeInput) ?? [];
  const data = input.data === undefined ? draft?.data : input.data;
  const targets = selections.flatMap((selection) =>
    selection.captured ? [selection.target] : [],
  );
  const summary = ingress.summarize(
    plugin,
    { ...input, changes, data },
    draft?.targets ?? targets,
  );
  const fields = { summary, ...(data === undefined ? {} : { data }) };
  if (draft)
    return session.editDraft({
      id: draft.id,
      draftVersion: draft.draftVersion,
      patch: {
        ...fields,
        ...(input.changes ? { changes: input.changes } : {}),
      },
    });
  if (targets.length !== selections.length) return Promise.resolve(false);
  return session
    .saveDraft({
      review: {
        ...fields,
        changes,
        tool: plugin.id,
        targets,
        context,
        ...(relatedTo ? { relatedTo } : {}),
      },
    })
    .then(() => true);
}

export async function confirmDraft(
  controller: DraftController,
  editor: DraftEditor,
  input: DraftInput,
  view: EditorInput,
) {
  const { session } = controller;
  if (
    view.active() !== editor ||
    busy(editor) ||
    !draftIsPending(session, editor)
  )
    return false;
  const blocked = confirmBlock(session, view.selection());
  if (blocked) {
    editor.error.set(blocked);
    return false;
  }
  editor.error.set('');
  const comment =
    editor.plugin.comment === false
      ? editor.draft?.summary.comment
      : view.comment().trim();
  editor.submitting = true;
  const restore = view.freeze();
  let saved: boolean;
  try {
    const data = input.data === undefined ? view.data() : input.data;
    saved = await saveDraft(
      controller,
      editor.plugin,
      { ...input, data, comment },
      view.selection(),
      editor.draft,
      editor.relatedTo,
    );
    if (!saved) {
      editor.error.set(session.error() || 'The draft could not be saved.');
      if (
        session.connection() === 'connected' &&
        !session.snapshot()?.session.ended
      )
        session.error.set('');
    }
  } catch (cause) {
    editor.error.set(errorMessage(cause) || 'The draft could not be saved.');
    return false;
  } finally {
    editor.submitting = false;
    restore();
  }
  if (saved && view.active() === editor) view.close();
  return saved;
}

export async function removeDraft(
  { saves, page, discard }: DraftController,
  id: string,
  active: () => DraftEditor | undefined,
  close: () => void,
) {
  const current = active();
  if (current && busy(current)) return;
  const editor = current?.draft?.id === id ? current : undefined;
  if (editor) editor.deleting = true;
  let saved: boolean;
  try {
    saved = await removeKeyed(saves, id, page.route.address(), discard);
  } finally {
    if (editor) editor.deleting = false;
  }
  if (saved && editor && active() === editor) close();
}
