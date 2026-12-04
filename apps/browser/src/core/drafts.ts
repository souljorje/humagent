import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { OwnerDraft } from '@humagent/contracts/owner';
import {
  changeInput,
  continueChanges,
  errorMessage,
  isSamePageReply,
  OperationError,
  ownerContext,
} from '@humagent/shared';
import {
  ALREADY_PROCESSED,
  createOperationId,
  OPERATION_EXPIRED,
} from '@humagent/shared/operation-id';

import type { Page, SelectionContext } from '#browser/page/page';
import type { DraftInput, Plugin } from '#browser/plugin-api';
import {
  findReviewItem,
  reviewContentOf,
  type ReviewEntry,
  type ReviewIngress,
} from '#browser/reviews';
import type { Signal } from '#browser/signal';

import { reply, type ReplyTarget } from './item-actions';
import { type KeyedSaves, removeKeyed } from './keyed';
import {
  EXPIRED_INTENT,
  type OwnerSession,
  type OwnerState,
  showWriteError,
  staleDraft,
  writeBlock,
} from './session';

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
  draft?: ReviewEntry;
  sent?: OwnerInput<'confirm'>['review'] & {
    readonly id: string;
    readonly reconciled?: true;
  };
  readonly relatedTo?: string;
  readonly error: Signal<string>;
  submitting?: boolean;
  deleting?: boolean;
  confirmation?: OwnerInput<'confirm'>;
  readonly replyTarget?: ReplyTarget;
  replyIntent?: OwnerInput<'reply'>;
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
  { session, page, ingress }: DraftController,
  { plugin, draft, sent, relatedTo }: DraftEditor,
  intent: OwnerInput<'confirm'>['intent'],
  input: DraftInput,
  selection: SelectionContext | undefined,
) {
  if (!selection || !page.resolveSelections(selection))
    throw new Error(TARGET_UNAVAILABLE);
  const { context, selections } = selection;
  const saved = draft ? reviewContentOf(draft) : sent;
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
  const original =
    sent && findReviewItem(session.snapshot()?.artifact, sent.id);
  const related = draft
    ? saved?.relatedTo
    : sent
      ? isSamePageReply(original?.content, context.page)
        ? sent.id
        : undefined
      : relatedTo;
  return {
    intent,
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
  controller: DraftController,
  editor: DraftEditor,
  request: OwnerInput<'confirm'>,
  view: EditorInput,
  repeat = false,
) {
  const { session, page } = controller;
  const reply = await session.confirm(
    request,
    (intent) => {
      editor.confirmation = intent;
    },
    () => {
      const selection = view.selection();
      const currentPage = page.route.address();
      if (
        view.active() !== editor ||
        !selection ||
        request.review.context.page !== currentPage ||
        !page.resolveSelections(selection)
      )
        throw new OperationError('INVALID_SELECTION', TARGET_UNAVAILABLE);
      const related = request.review.relatedTo;
      if (!repeat && !request.previous && related !== undefined) {
        const accepted = findReviewItem(session.snapshot()?.artifact, related);
        if (!isSamePageReply(accepted?.content, currentPage))
          throw new OperationError(
            'INVALID_INPUT',
            'The related review is no longer available on this page.',
          );
      }
    },
  );
  if (reply.status === OPERATION_EXPIRED) throw new Error(EXPIRED_INTENT);
  if (reply.status === ALREADY_PROCESSED) {
    editor.draft = undefined;
    return;
  }
  const artifact = (session.snapshot() ?? reply).artifact;
  if (reply.intent === 'publish') {
    editor.sent = { ...request.review, id: reply.reviewId };
    editor.draft = undefined;
    return;
  }
  // Keep the accepted draft context so the editor can switch to its read-only review.
  editor.draft =
    artifact.pending.find(({ id }) => id === reply.reviewId) ??
    findReviewItem(artifact, reply.reviewId);
}

async function reconcileLive(
  session: OwnerSession,
  editor: DraftEditor,
  earlier: OwnerInput<'confirm'>,
  view: EditorInput,
) {
  const reply = await session.lookupConfirmation(earlier.operation);
  if (view.active() !== editor) throw new Error(TARGET_UNAVAILABLE);
  editor.confirmation = undefined;
  if (reply.status === OPERATION_EXPIRED) throw new Error(EXPIRED_INTENT);
  if (reply.status === 'unknown') return;
  editor.sent = { ...earlier.review, id: reply.reviewId, reconciled: true };
  editor.draft = undefined;
  throw new Error(
    'Your earlier change was sent. Confirm again to send this one too.',
  );
}

async function saveInteraction(
  controller: DraftController,
  editor: DraftEditor,
  intent: OwnerInput<'confirm'>['intent'],
  input: DraftInput,
  view: EditorInput,
) {
  const { session } = controller;
  const earlier = editor.confirmation;
  if (earlier?.intent === 'publish')
    await reconcileLive(session, editor, earlier, view);
  // Cleanup can remove the related review before its snapshot reaches this tab.
  if (editor.sent?.reconciled) await session.view();
  let payload = confirmation(
    controller,
    editor,
    intent,
    input,
    view.selection(),
  );
  if (earlier?.intent === 'save-draft') {
    await saveConfirmation(controller, editor, earlier, view, true);
    const { operation: _, ...earlierPayload } = earlier;
    if (JSON.stringify(earlierPayload) === JSON.stringify(payload)) return;
    payload = confirmation(controller, editor, intent, input, view.selection());
  }
  if (!draftIsPending(session, editor))
    throw new Error('The draft is no longer pending.');
  await saveConfirmation(
    controller,
    editor,
    { ...payload, operation: createOperationId() },
    view,
  );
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
  const intent = session.feedbackMode() === 'live' ? 'publish' : 'save-draft';
  editor.error.set('');
  const comment =
    editor.plugin.comment === false
      ? (editor.draft ? reviewContentOf(editor.draft) : editor.sent)?.summary
          .comment
      : view.comment().trim();
  editor.submitting = true;
  const restore = view.freeze();
  try {
    if (editor.replyTarget) {
      await reply(
        session,
        editor,
        editor.replyTarget,
        comment ?? '',
        () => view.active() === editor,
      );
    } else {
      const data = input.data === undefined ? view.data() : input.data;
      await saveInteraction(
        controller,
        editor,
        intent,
        { ...input, data, comment },
        view,
      );
    }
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
  { session, saves, page, discard }: DraftController,
  draft: OwnerDraft,
  active: () => DraftEditor | undefined,
  close: () => void,
) {
  const current = active();
  if (current && busy(current)) return;
  const editor = current?.draft?.id === draft.id ? current : undefined;
  if (editor) editor.deleting = true;
  try {
    await removeKeyed(saves, draft, page.route.address(), discard);
    if (editor && active() === editor) close();
  } catch (cause) {
    if (editor && staleDraft(cause)) {
      const latest = session
        .snapshot()
        ?.artifact.pending.find(({ id }) => id === draft.id);
      if (latest) editor.draft = latest;
    }
    showWriteError(session, cause);
  } finally {
    if (editor) editor.deleting = false;
  }
}
