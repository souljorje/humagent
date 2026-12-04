import type { Input } from '@humagent/contracts/operations';
import type { SavedReview, SentReview } from '@humagent/contracts/schemas';
import {
  changeInput,
  continueChanges,
  errorMessage,
  ownerContext,
} from '@humagent/shared';

import type { Page, SelectionContext } from '#workspace/page/page';
import type { DraftInput, Plugin } from '#workspace/plugin-api';
import type { ReviewIngress } from '#workspace/reviews';
import type { Signal } from '#workspace/signal';

import { type KeyedSaves, removeKeyed } from './keyed';
import { type OwnerSession, type OwnerState, writeBlock } from './session';

/** Save refuses a selection whose targets no longer resolve. */
export const TARGET_UNAVAILABLE =
  'Target unavailable. Cancel this edit and inspect the page.';

export interface DraftController {
  readonly session: OwnerSession;
  readonly page: Page;
  readonly ingress: ReviewIngress;
  readonly saves: KeyedSaves;
  readonly discard: (key: string, page: string) => void;
}

export interface DraftEditor {
  readonly plugin: Plugin;
  draft?: SavedReview | SentReview;
  sent?: SentReview;
  readonly relatedTo?: string;
  readonly error: Signal<string>;
  submitting?: boolean;
  deleting?: boolean;
  confirmation?: Input<'confirm'>;
}

interface EditorInput {
  readonly active: () => DraftEditor | undefined;
  readonly selection: () => SelectionContext | undefined;
  readonly comment: () => string;
  readonly data: () => DraftInput['data'];
  readonly freeze: () => () => void;
  readonly accepted: () => void;
}

export const busy = (editor: DraftEditor) =>
  !!(editor.submitting || editor.deleting);

export function draftIsPending(session: OwnerState, { draft }: DraftEditor) {
  return (
    !draft ||
    session.snapshot()?.artifact.pending.some(({ id }) => id === draft.id)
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

function confirmation(
  { page, ingress }: DraftController,
  { plugin, draft, sent, relatedTo }: DraftEditor,
  mode: Input<'confirm'>['mode'],
  input: DraftInput,
  selection: SelectionContext | undefined,
) {
  if (!selection || !page.resolveSelections(selection))
    throw new Error(TARGET_UNAVAILABLE);
  const { context, selections } = selection;
  const saved = draft ?? sent;
  const before = saved?.changes.map(changeInput) ?? [];
  const changes = input.changes
    ? continueChanges(input.changes, before)
    : before;
  const data = input.data === undefined ? saved?.data : input.data;
  const captured = selections.flatMap((selection) =>
    selection.captured ? [selection.target] : [],
  );
  if (!saved && captured.length !== selections.length)
    throw new Error(TARGET_UNAVAILABLE);
  const targets = saved?.targets ?? captured;
  const summary = ingress.summarize(
    plugin,
    { ...input, changes, data },
    targets,
  );
  const related = saved?.relatedTo ?? relatedTo;
  return {
    mode,
    ...(draft
      ? { previous: { id: draft.id, version: draft.draftVersion } }
      : {}),
    review: {
      summary,
      ...(data === undefined ? {} : { data }),
      changes,
      tool: plugin.id,
      targets,
      context: ownerContext(saved?.context ?? context),
      ...(related ? { relatedTo: related } : {}),
    },
  };
}

async function saveConfirmation(
  session: OwnerSession,
  editor: DraftEditor,
  request: Input<'confirm'>,
) {
  editor.confirmation = request;
  const reply = await session.confirm(request, () => {
    editor.confirmation = undefined;
  });
  editor.confirmation = undefined;
  const { pending, sent } = (session.snapshot() ?? reply).artifact;
  // Keep the accepted draft context so the editor can switch to its read-only review.
  editor.draft =
    pending.find(({ id }) => id === reply.reviewId) ??
    (request.mode === 'collect'
      ? sent.find(({ id }) => id === reply.reviewId)
      : undefined);
}

async function reconcileConfirmation(
  session: OwnerSession,
  editor: DraftEditor,
  earlier: Input<'confirm'>,
  view: EditorInput,
) {
  const { pending, sent } = (await session.view()).artifact;
  if (view.active() !== editor) return false;
  if (earlier.mode === 'collect') {
    const saved = pending.find(
      ({ confirmationId }) => confirmationId === earlier.operation,
    );
    if (!saved) await saveConfirmation(session, editor, earlier);
    else {
      editor.draft = saved;
      editor.confirmation = undefined;
    }
    return true;
  }
  editor.confirmation = undefined;
  const accepted = sent.find(
    ({ submission }) => submission === earlier.operation,
  );
  if (!accepted) return true;
  editor.sent = accepted;
  editor.draft = undefined;
  editor.error.set(
    'Your earlier change was sent. Confirm again to send this one too.',
  );
  return false;
}

async function saveInteraction(
  controller: DraftController,
  editor: DraftEditor,
  mode: Input<'confirm'>['mode'],
  input: DraftInput,
  view: EditorInput,
) {
  const { session } = controller;
  let payload = confirmation(controller, editor, mode, input, view.selection());
  const earlier = editor.confirmation;
  if (earlier) {
    if (!(await reconcileConfirmation(session, editor, earlier, view)))
      return false;
    if (view.active() !== editor) return false;
    const { operation: _, ...intent } = earlier;
    if (
      earlier.mode === 'collect' &&
      JSON.stringify(intent) === JSON.stringify(payload)
    )
      return true;
    payload = confirmation(controller, editor, mode, input, view.selection());
  }
  if (!draftIsPending(session, editor))
    throw new Error('The draft is no longer pending.');
  await saveConfirmation(session, editor, {
    ...payload,
    operation: crypto.randomUUID(),
  });
  return true;
}

export async function confirmInteraction(
  controller: DraftController,
  editor: DraftEditor,
  input: DraftInput,
  view: EditorInput,
) {
  const { session } = controller;
  if (view.active() !== editor || busy(editor)) return false;
  const blocked = confirmBlock(session, view.selection());
  if (blocked) {
    editor.error.set(blocked);
    return false;
  }
  const mode = session.snapshot()?.artifact.mode;
  if (!mode) return false;
  editor.error.set('');
  const comment =
    editor.plugin.comment === false
      ? (editor.draft ?? editor.sent)?.summary.comment
      : view.comment().trim();
  editor.submitting = true;
  const restore = view.freeze();
  try {
    const data = input.data === undefined ? view.data() : input.data;
    if (
      !(await saveInteraction(
        controller,
        editor,
        mode,
        { ...input, data, comment },
        view,
      ))
    )
      return false;
  } catch (cause) {
    editor.error.set(
      errorMessage(cause) || 'The review could not be confirmed.',
    );
    return false;
  } finally {
    editor.submitting = false;
    restore();
  }
  if (view.active() === editor) view.accepted();
  return true;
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
