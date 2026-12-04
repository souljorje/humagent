import type { Input } from '@humagent/contracts/operations';
import type {
  AgentState,
  AgentView,
  OwnerView,
  QueryResult,
  Review,
  SavedReview,
} from '@humagent/contracts/schemas';

import {
  expired,
  heldItems,
  type ItemEntry,
  itemKey,
  items,
  itemView,
  progressOf,
  submissionItems,
} from './items';
import { hasPendingItems, hasUnfinishedReceipts } from './receipts';
import type { Artifact, FeedbackDelivery, Receipt, Submission } from './types';

function sourceOf({ source }: Artifact) {
  return { kind: source.kind, value: source.value };
}

function detailsOf(artifact: Artifact) {
  const { id, title, createdAt, ended, instruction } = artifact;
  return {
    id,
    title,
    createdAt,
    ended,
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

function captured({ id, revision, source, page, instruction }: Submission) {
  return {
    submission: id,
    revision,
    source,
    page,
    instruction: instruction?.text,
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
  const entries = items(artifact)
    .filter(({ lifecycle }) => !expired(lifecycle, at))
    .toArray();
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
        confirmationId: _confirmationId,
        key: _key,
        lifecycle: _lifecycle,
        ...review
      } = entry.review;
      return [
        {
          ...review,
          ...itemView(entry, held),
          submission: entry.submission.id,
          instruction: entry.submission.instruction?.text,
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
              instruction: entry.submission.instruction!.text,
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
  const entries = items(artifact)
    .filter(({ lifecycle }) => !expired(lifecycle, at))
    .toArray();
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
): FeedbackDelivery {
  const included = new Map(receipt.items.map((item) => [itemKey(item), item]));
  const feedback = artifact.submissions.flatMap((submission) => {
    const group = submissionItems(submission)
      .filter(({ item }) => included.has(itemKey(item)))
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
    attempt: artifact.attempt!.id,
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
  const page = items(artifact)
    .filter(
      (entry) =>
        (!submission || entry.submission.id === submission) &&
        (!tool || entry.review?.tool === tool) &&
        !expired(entry.lifecycle, at),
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
