import type { Input } from '@humagent/contracts/operations';
import type {
  AgentState,
  AgentView,
  ItemProjection,
  OwnerView,
  QueryResult,
  Review,
  SavedReview,
} from '@humagent/contracts/schemas';
import { ITEM_STATES } from '@humagent/shared';

import {
  isWithdrawable,
  type ItemEntry,
  liveItems,
  submissionItems,
} from './items';
import {
  currentMembership,
  hasPendingItems,
  hasUnfinishedReceipts,
  heldItems,
  type ReceiptMembers,
  receiptMembers,
} from './receipts';
import type { Artifact, FeedbackDelivery, Receipt, Submission } from './types';

function itemState(entry: ItemEntry, held: ReceiptMembers) {
  const { lifecycle } = entry;
  if (lifecycle.decision) return lifecycle.decision.state;
  return currentMembership(held, entry) ? 'processing' : 'queued';
}

function itemView(entry: ItemEntry, held: ReceiptMembers): ItemProjection {
  const { conversation, decision } = entry.lifecycle;
  const block = decision?.state === 'blocked' ? decision : undefined;
  const requestedAction = block && {
    block: block.block,
    humanRequired: block.humanRequired,
  };
  return {
    state: itemState(entry, held),
    conversation,
    decidedAt: decision?.at,
    expiresAt: decision?.state === 'completed' ? decision.expiresAt : undefined,
    withdrawable: isWithdrawable(entry.lifecycle),
    requestedAction,
  };
}

function progressOf(entries: readonly ItemEntry[], held: ReceiptMembers) {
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

function sourceOf({ source }: Artifact) {
  return { kind: source.kind, value: source.value };
}

function detailsOf(artifact: Artifact) {
  const { id, title, createdAt, instruction } = artifact;
  return {
    id,
    title,
    createdAt,
    instruction,
    source: sourceOf(artifact),
  };
}

function reviewContent(
  saved: SavedReview,
): Review & Pick<SavedReview, 'draftVersion'> {
  const {
    id,
    tool,
    targets,
    changes,
    summary,
    context,
    data,
    relatedTo,
    draftVersion,
  } = saved;
  return {
    id,
    draftVersion,
    tool,
    targets,
    changes: changes.toSorted((a, b) => a.order - b.order),
    summary,
    context,
    ...(data === undefined ? {} : { data }),
    ...(relatedTo === undefined ? {} : { relatedTo }),
  };
}

function instructionText({ instruction }: Submission) {
  if (instruction?.lifecycle?.decision?.state !== 'withdrawn')
    return instruction?.text;
}

function captured(submission: Submission) {
  const { id, revision, source, page } = submission;
  return {
    submission: id,
    revision,
    source,
    page,
    instruction: instructionText(submission),
  };
}

function sentSubmissions(
  entries: readonly ItemEntry[],
  held: ReturnType<typeof heldItems>,
) {
  return [...Map.groupBy(entries, ({ submission }) => submission)].map(
    ([submission, group]) => ({
      id: submission.id,
      revision: submission.revision,
      reviewIds: group.flatMap(({ review }) => (review ? [review.id] : [])),
      progress: progressOf(group, held),
    }),
  );
}

export function ownerView(artifact: Artifact, at: number): OwnerView {
  const entries = liveItems(artifact, at).toArray();
  const held = heldItems(artifact);
  return {
    ...detailsOf(artifact),
    mode: artifact.mode,
    instructionVersion: artifact.instructionVersion,
    progress: progressOf(entries, held),
    submissions: sentSubmissions(entries, held),
    pending: artifact.drafts,
    sent: entries.flatMap((entry) => {
      if (!entry.review) return [];
      const {
        local: _local,
        key: _key,
        lifecycle: _lifecycle,
        ...review
      } = entry.review;
      return [
        {
          ...review,
          ...itemView(entry, held),
          submission: entry.submission.id,
          instruction: instructionText(entry.submission),
        },
      ];
    }),
    instructions: entries.flatMap((entry) =>
      entry.review
        ? []
        : [
            {
              ...captured(entry.submission),
              ...itemView(entry, held),
            },
          ],
    ),
  };
}

export function agentState(artifact: Artifact, waiting: boolean): AgentState {
  if (hasUnfinishedReceipts(artifact)) return 'working';
  if (hasPendingItems(artifact)) return 'sent';
  return waiting ? 'connected' : 'idle';
}

export function agentView(
  artifact: Artifact,
  waiting: boolean,
  at: number,
): AgentView {
  const entries = liveItems(artifact, at).toArray();
  const held = heldItems(artifact);
  return {
    ...detailsOf(artifact),
    pending: artifact.drafts.map(({ id, tool, summary, context }) => ({
      id,
      tool,
      summary,
      context,
    })),
    sent: sentSubmissions(entries, held),
    progress: progressOf(entries, held),
    agent: agentState(artifact, waiting),
    ...(artifact.attempt ? { attempt: artifact.attempt.id } : {}),
  };
}

export function deliveryView(
  artifact: Artifact,
  receipt: Receipt,
  attempt: string,
): FeedbackDelivery {
  const included = receiptMembers(receipt);
  const feedback = artifact.submissions.flatMap((submission) => {
    const group = submissionItems(submission)
      .filter((entry) => currentMembership(included, entry))
      .toArray();
    if (!group.length) return [];
    const { submission: id, ...context } = captured(submission);
    const instruction = group.find(({ item }) => item.kind === 'instruction');
    return [
      {
        id,
        ...context,
        instructionItem: instruction && itemView(instruction, included),
        reviews: group.flatMap((entry) =>
          entry.review
            ? [{ ...reviewContent(entry.review), ...itemView(entry, included) }]
            : [],
        ),
      },
    ];
  });
  return {
    status: 'feedback',
    source: sourceOf(artifact),
    attempt,
    receipt: receipt.id,
    feedback,
  };
}

export function queryView(
  artifact: Artifact,
  {
    submission,
    tool,
    state,
    limit: requested,
    cursor: start,
  }: Omit<Input<'query'>, 'artifact'>,
  at: number,
): QueryResult {
  const limit = Math.max(1, Math.min(100, Number(requested ?? 25)));
  const cursor = Number(start ?? 0);
  const held = heldItems(artifact);
  const page = liveItems(artifact, at)
    .filter(
      (entry) =>
        (!submission || entry.submission.id === submission) &&
        (!tool || entry.review?.tool === tool),
    )
    .map((entry) => ({ entry, projection: itemView(entry, held) }))
    .filter(({ projection }) => !state || projection.state === state)
    .drop(cursor)
    .take(limit + 1)
    .toArray();
  const result = page.slice(0, limit).map(({ entry, projection }) => ({
    ...captured(entry.submission),
    ...(entry.review && {
      page: entry.review.context.page,
      revision: entry.review.context.revision,
      source: entry.review.context.source,
    }),
    ...projection,
    item: entry.item,
    review: entry.review && reviewContent(entry.review),
  }));
  return page.length > limit
    ? { items: result, next: String(cursor + limit) }
    : { items: result };
}
