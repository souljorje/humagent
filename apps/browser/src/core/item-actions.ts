import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { OwnerReview } from '@humagent/contracts/owner';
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

export type ReplyTarget = Pick<OwnerInput<'reply'>, 'review' | 'block'>;

export function reviewReplyAction(
  review: OwnerReview | undefined,
  page: string,
) {
  if (!review) return;
  if (review.state.kind === 'blocked' && review.state.humanRequired)
    return {
      kind: 'reply' as const,
      target: {
        review: review.id,
        block: review.state.block,
      },
    };
  if (isSamePageReply(review.content, page))
    return { kind: 'related' as const, review };
}

interface ReplyEditor {
  replyIntent?: OwnerInput<'reply'>;
}

function findItem(session: OwnerSession, id: string) {
  return session
    .snapshot()
    ?.artifact.reviews.find((review) => review.id === id);
}

export async function reply(
  session: OwnerSession,
  editor: ReplyEditor,
  { review, block }: ReplyTarget,
  text: string,
  current: () => boolean,
) {
  const earlier = editor.replyIntent;
  const retry = earlier?.text === text ? earlier : undefined;
  const input = retry ?? {
    review,
    block,
    text,
    operation: createOperationId(),
  };
  const result = await session.reply(
    input,
    (intent) => {
      editor.replyIntent = intent;
    },
    () => {
      if (!current()) throw new Error('The reply editor is closed.');
      if (retry) return;
      const action = findItem(session, review)?.state;
      if (
        action?.kind !== 'blocked' ||
        !action.humanRequired ||
        action.block !== block
      )
        throw new Error('The requested action is no longer available.');
    },
  );
  if (result.status === OPERATION_EXPIRED) throw new Error(EXPIRED_INTENT);
}

export function withdrawAction(session: OwnerSession) {
  const pending = new Set<string>();
  return async (review: string) => {
    if (
      pending.has(review) ||
      writeBlock(session) ||
      !findItem(session, review)?.withdrawable
    )
      return;
    pending.add(review);
    try {
      await session.withdraw({ review });
    } catch (cause) {
      showWriteError(session, cause);
    } finally {
      pending.delete(review);
    }
  };
}
