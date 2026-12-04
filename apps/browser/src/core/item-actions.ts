import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { SentReview } from '@humagent/contracts/owner';
import type { ItemSelector } from '@humagent/contracts/primitives';
import { isSamePageReply } from '@humagent/shared';
import {
  createOperationId,
  OPERATION_EXPIRED,
} from '@humagent/shared/operation-id';

import {
  EXPIRED_INTENT,
  type OwnerSession,
  showWriteError,
  writeBlock,
} from './session';

export type ReplyTarget = Pick<OwnerInput<'reply'>, 'item' | 'block'>;

export function reviewReplyAction(
  review: SentReview | undefined,
  page: string,
) {
  if (!review) return;
  if (review.requestedAction?.humanRequired)
    return {
      kind: 'reply' as const,
      target: {
        item: { kind: 'review' as const, id: review.id },
        block: review.requestedAction.block,
      },
    };
  if (isSamePageReply(review, page))
    return { kind: 'related' as const, review };
}

interface ReplyEditor {
  replyIntent?: OwnerInput<'reply'>;
}

function findItem(session: OwnerSession, { kind, id }: ItemSelector) {
  const artifact = session.snapshot()?.artifact;
  return kind === 'review'
    ? artifact?.sent.find((review) => review.id === id)
    : artifact?.instructions.find(({ submission }) => submission === id);
}

export async function reply(
  session: OwnerSession,
  editor: ReplyEditor,
  { item, block }: ReplyTarget,
  text: string,
  current: () => boolean,
) {
  const earlier = editor.replyIntent;
  const retry = earlier?.text === text ? earlier : undefined;
  const input = retry ?? { item, block, text, operation: createOperationId() };
  const result = await session.reply(
    input,
    (intent) => {
      editor.replyIntent = intent;
    },
    () => {
      if (!current()) throw new Error('The reply editor is closed.');
      if (retry) return;
      const action = findItem(session, item)?.requestedAction;
      if (!action?.humanRequired || action.block !== block)
        throw new Error('The requested action is no longer available.');
    },
  );
  if (result.status === OPERATION_EXPIRED) throw new Error(EXPIRED_INTENT);
}

export function withdrawAction(session: OwnerSession) {
  const pending = new Set<string>();
  return async (item: ItemSelector) => {
    const key = item.kind + ':' + item.id;
    if (
      pending.has(key) ||
      writeBlock(session) ||
      !findItem(session, item)?.withdrawable
    )
      return;
    pending.add(key);
    try {
      await session.withdraw({ item });
    } catch (cause) {
      showWriteError(session, cause);
    } finally {
      pending.delete(key);
    }
  };
}
