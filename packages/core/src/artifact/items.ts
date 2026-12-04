import type {
  AcceptedReview,
  ItemLifecycle,
  ItemProjection,
  ItemSelector,
} from '@humagent/contracts/schemas';
import { ITEM_STATES } from '@humagent/shared';

import { ensure } from '#errors';

import type { Artifact, Membership, Submission } from './types';

export const NEW_ITEM: ItemLifecycle = { conversation: [] };

interface ItemEntry {
  readonly item: ItemSelector;
  readonly submission: Submission;
  readonly review?: AcceptedReview;
  readonly lifecycle: ItemLifecycle;
}

export function itemKey({ kind, id }: ItemSelector) {
  return kind + ':' + id;
}

export function* submissionItems(submission: Submission): Generator<ItemEntry> {
  const lifecycle = submission.instruction?.lifecycle;
  if (lifecycle)
    yield {
      item: { kind: 'instruction', id: submission.id },
      submission,
      lifecycle,
    };
  for (const review of submission.reviews)
    yield {
      item: { kind: 'review', id: review.id },
      submission,
      review,
      lifecycle: review.lifecycle,
    };
}

export function* items(artifact: Artifact) {
  for (const submission of artifact.submissions)
    yield* submissionItems(submission);
}

export function expired({ decision }: ItemLifecycle, at: number) {
  return decision?.state === 'completed' && decision.expiresAt <= at;
}

export function requireItem(
  artifact: Artifact,
  item: ItemSelector,
  at: number,
) {
  const key = itemKey(item);
  const entry = items(artifact).find((entry) => itemKey(entry.item) === key);
  ensure(
    entry && !expired(entry.lifecycle, at),
    'Item is missing or expired',
    'ITEM_NOT_FOUND',
  );
  return entry;
}

export function roundOf({ conversation }: ItemLifecycle) {
  return conversation.reduce(
    (round, entry) => round + Number(entry.kind === 'clarification'),
    0,
  );
}

export function currentMember(member: Membership, lifecycle: ItemLifecycle) {
  return member.round === roundOf(lifecycle);
}

export function heldItems(artifact: Artifact) {
  const held = new Map<string, Membership>();
  for (const receipt of artifact.attempt?.receipts ?? [])
    for (const member of receipt.items) held.set(itemKey(member), member);
  return held;
}

export function itemState(
  entry: ItemEntry,
  held: ReadonlyMap<string, Membership>,
) {
  const { lifecycle } = entry;
  if (lifecycle.decision) return lifecycle.decision.state;
  const member = held.get(itemKey(entry.item));
  return member && currentMember(member, lifecycle) ? 'processing' : 'queued';
}

export function itemView(
  entry: ItemEntry,
  held: ReadonlyMap<string, Membership>,
): ItemProjection {
  const {
    lifecycle: { conversation, decision },
  } = entry;
  const responseText = conversation.findLast(
    ({ kind }) => kind === 'response',
  )?.text;
  const block = decision?.state === 'blocked' ? decision : undefined;
  const requestedAction = block && {
    block: block.block,
    humanRequired: block.humanRequired,
    text: conversation.find(
      (entry) => entry.kind === 'response' && entry.id === block.block,
    )!.text,
  };
  return {
    state: itemState(entry, held),
    conversation,
    decidedAt: decision?.at,
    expiresAt: decision?.state === 'completed' ? decision.expiresAt : undefined,
    responseText: requestedAction?.text ?? responseText,
    requestedAction,
  };
}

export function progressOf(
  entries: readonly ItemEntry[],
  held: ReadonlyMap<string, Membership>,
) {
  const counts = Object.fromEntries(
    ITEM_STATES.map((state) => [state, 0]),
  ) as Record<(typeof ITEM_STATES)[number], number>;
  let needsAttention = 0;
  let waiting = 0;
  for (const entry of entries) {
    counts[itemState(entry, held)]++;
    const decision = entry.lifecycle.decision;
    if (decision?.state === 'blocked') {
      if (decision.humanRequired) needsAttention++;
      else waiting++;
    }
  }
  return { ...counts, total: entries.length, needsAttention, waiting };
}

function updateSubmission(
  submission: Submission,
  changes: ReadonlyMap<string, ItemLifecycle>,
) {
  const lifecycle = changes.get(
    itemKey({ kind: 'instruction', id: submission.id }),
  );
  return {
    ...submission,
    reviews: submission.reviews.map((review) => {
      const lifecycle = changes.get(itemKey({ kind: 'review', id: review.id }));
      return lifecycle ? { ...review, lifecycle } : review;
    }),
    ...(lifecycle && submission.instruction
      ? { instruction: { ...submission.instruction, lifecycle } }
      : {}),
  };
}

export function updateItems(
  artifact: Artifact,
  entries: readonly ItemEntry[],
  update: (lifecycle: ItemLifecycle) => ItemLifecycle,
): Artifact {
  const bySubmission = new Map<Submission, Map<string, ItemLifecycle>>();
  for (const { item, submission, lifecycle } of entries) {
    const changes =
      bySubmission.get(submission) ?? new Map<string, ItemLifecycle>();
    changes.set(itemKey(item), update(lifecycle));
    bySubmission.set(submission, changes);
  }
  if (!bySubmission.size) return artifact;
  return {
    ...artifact,
    submissions: artifact.submissions.map((submission) => {
      const changes = bySubmission.get(submission);
      return changes ? updateSubmission(submission, changes) : submission;
    }),
  };
}

export type { ItemEntry };
