import type { Clarification, ItemLifecycle } from '@humagent/contracts/schemas';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import {
  expired,
  itemKey,
  items,
  requireItem,
  roundOf,
  updateItems,
} from './items';
import type { Artifact, WriteOf } from './types';
import { text } from './validate';

function clarifications({ conversation }: ItemLifecycle) {
  return conversation
    .values()
    .filter((entry): entry is Clarification => entry.kind === 'clarification');
}

function* replyOperations(artifact: Artifact) {
  for (const { item, lifecycle } of items(artifact))
    for (const clarification of clarifications(lifecycle))
      yield { item, clarification };
}

export function ensureUnusedReplyId(artifact: Artifact, id: string) {
  ensure(
    !replyOperations(artifact).some(
      ({ clarification }) => clarification.operation === id,
    ),
    'Operation ID already names a reply',
    'OPERATION_CONFLICT',
  );
}

export function reply(artifact: Artifact, write: WriteOf<'reply'>) {
  const { operation, item, block, at } = write;
  const prior = replyOperations(artifact).find(
    ({ clarification }) => clarification.operation === operation,
  );
  if (prior) {
    ensure(
      itemKey(prior.item) === itemKey(item) &&
        prior.clarification.block === block &&
        prior.clarification.text === write.text,
      'Reply ID already names different content',
      'OPERATION_CONFLICT',
    );
    return artifact;
  }
  ensure(
    !artifact.submissions.some(({ id }) => id === operation),
    'Operation ID already names a submission',
    'OPERATION_CONFLICT',
  );
  const entry = requireItem(artifact, item, at);
  const { decision } = entry.lifecycle;
  ensure(
    decision?.state === 'blocked' &&
      decision.humanRequired &&
      decision.block === block,
    'Reply must identify the outstanding human action',
    'STALE_ACTION',
  );
  const clarification: Clarification = {
    kind: 'clarification',
    operation,
    block,
    at,
    text: text(write.text, 'Clarification', LIMITS.comment),
  };
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    decision: undefined,
    conversation: [...lifecycle.conversation, clarification],
  }));
}

function pruneReceipts(artifact: Artifact): Artifact {
  const { attempt } = artifact;
  if (!attempt?.receipts.length) return artifact;
  const retained = new Map(
    items(artifact).map(({ item, lifecycle }) => [
      itemKey(item),
      roundOf(lifecycle),
    ]),
  );
  const receipts = attempt.receipts.flatMap((receipt) => {
    const members = receipt.items.filter(
      (member) => member.round === retained.get(itemKey(member)),
    );
    if (!members.length) return [];
    return [
      members.length === receipt.items.length
        ? receipt
        : {
            ...receipt,
            items: members,
          },
    ];
  });
  if (
    receipts.length === attempt.receipts.length &&
    receipts.every((receipt, index) => receipt === attempt.receipts[index])
  )
    return artifact;
  return { ...artifact, attempt: { ...attempt, receipts } };
}

function pruneItems(
  artifact: Artifact,
  remove: (lifecycle: ItemLifecycle) => boolean,
): Artifact {
  let removed = false;
  const operations: string[] = [];
  const submissions = artifact.submissions.flatMap((submission) => {
    const reviews = submission.reviews.filter(({ lifecycle }) => {
      if (!remove(lifecycle)) return true;
      removed = true;
      for (const reply of clarifications(lifecycle))
        operations.push(reply.operation);
      return false;
    });
    const { instruction } = submission;
    const clear = instruction?.lifecycle && remove(instruction.lifecycle);
    if (clear) {
      removed = true;
      for (const reply of clarifications(instruction.lifecycle!))
        operations.push(reply.operation);
    }
    if (!reviews.length && (!instruction?.lifecycle || clear)) {
      operations.push(submission.id);
      return [];
    }
    if (!clear && reviews.length === submission.reviews.length)
      return [submission];
    return [
      {
        ...submission,
        reviews,
        instruction: clear ? { text: instruction.text } : instruction,
      },
    ];
  });
  if (!removed) return pruneReceipts(artifact);
  // After eviction, Send's versions are spent, Live only checks acceptance,
  // and a Reply's original block can never be outstanding again.
  const removedOperations = [
    ...artifact.removedOperations,
    ...operations,
  ].slice(-LIMITS.removedOperations);
  return pruneReceipts({ ...artifact, submissions, removedOperations });
}

export function expire(artifact: Artifact, at: number) {
  return pruneItems(artifact, (item) => expired(item, at));
}

export function clean(artifact: Artifact, completedOnly: boolean) {
  return pruneItems(
    artifact,
    ({ decision }) =>
      decision?.state === 'completed' ||
      (!completedOnly &&
        (decision?.state === 'failed' || decision?.state === 'withdrawn')),
  );
}
