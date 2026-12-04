import type { Input } from '@humagent/contracts/operations';
import type {
  AgentState,
  AgentView,
  OwnerView,
  QueryItem,
  QueryResult,
  Review,
  SavedReview,
} from '@humagent/contracts/schemas';

import { hasItems, pendingItems, pendingReceipt } from './submissions';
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

function reviewContent(saved: SavedReview): Review {
  const { id, tool, targets, changes, summary, context, data, relatedTo } =
    saved;
  return {
    id,
    tool,
    targets,
    changes: changes.toSorted((a, b) => a.order - b.order),
    summary,
    context,
    ...(data === undefined ? {} : { data }),
    ...(relatedTo === undefined ? {} : { relatedTo }),
  };
}

function progress(submission: Submission) {
  const instruction = submission.instruction && !submission.instruction.cleared;
  const pending = pendingItems(submission);
  const total = submission.reviews.length + Number(!!instruction);
  return {
    total,
    reported: total - pending.reviews.length - Number(pending.instruction),
  };
}

export function ownerView(artifact: Artifact): OwnerView {
  return {
    ...detailsOf(artifact),
    mode: artifact.mode,
    instructionVersion: artifact.instructionVersion,
    progress: artifact.submissions.map(progress).reduce(
      (sum, item) => ({
        total: sum.total + item.total,
        reported: sum.reported + item.reported,
      }),
      { total: 0, reported: 0 },
    ),
    pending: [...artifact.drafts],
    sent: artifact.submissions.flatMap(({ id, reviews }) =>
      reviews.map(
        ({
          local: _local,
          confirmationId: _confirmationId,
          key: _key,
          ...review
        }) => ({
          ...review,
          submission: id,
        }),
      ),
    ),
    instructions: artifact.submissions.flatMap(({ id, instruction }) =>
      instruction && !instruction.cleared
        ? [
            {
              submission: id,
              instruction: instruction.text,
              ...(instruction.outcome ? { outcome: instruction.outcome } : {}),
            },
          ]
        : [],
    ),
  };
}

export function hasUnfinishedReceipts(
  artifact: Artifact,
  pending = new Map(
    artifact.submissions.map((item) => [item.id, pendingItems(item)]),
  ),
) {
  return (
    artifact.attempt?.receipts.some(
      (receipt) => pendingReceipt(receipt, pending).items.length > 0,
    ) ?? false
  );
}

export function agentState(artifact: Artifact, waiting: boolean): AgentState {
  const pending = new Map(
    artifact.submissions.map((item) => [item.id, pendingItems(item)]),
  );
  if (hasUnfinishedReceipts(artifact, pending)) return 'working';
  if (pending.values().some(hasItems)) return 'sent';
  return waiting ? 'connected' : 'idle';
}

export function agentView(artifact: Artifact, waiting: boolean): AgentView {
  const held = new Set(
    artifact.attempt?.receipts.flatMap(({ items }) =>
      items.map(({ submission }) => submission),
    ),
  );
  return {
    ...detailsOf(artifact),
    pending: artifact.drafts.map(({ id, tool, summary, context }) => ({
      id,
      tool,
      summary,
      context,
    })),
    sent: artifact.submissions.map((submission) => {
      const { id, revision, reviews } = submission;
      const result = progress(submission);
      return {
        id,
        revision,
        reviewIds: reviews.map(({ id }) => id),
        progress: result,
        status:
          result.reported === result.total
            ? 'reported'
            : held.has(id)
              ? 'delivered'
              : 'queued',
      };
    }),
    agent: agentState(artifact, waiting),
    ...(artifact.attempt ? { attempt: artifact.attempt.id } : {}),
  };
}

export function deliveryView(
  artifact: Artifact,
  receipt: Receipt,
): FeedbackDelivery {
  const byId = new Map(artifact.submissions.map((item) => [item.id, item]));
  const feedback = receipt.items.map((item) => {
    const { id, revision, source, instruction, reviews } = byId.get(
      item.submission,
    )!;
    const included = new Set(item.reviews);
    return {
      id,
      revision,
      source,
      ...(instruction ? { instruction: instruction.text } : {}),
      reportInstruction: item.instruction,
      reviews: reviews.filter(({ id }) => included.has(id)).map(reviewContent),
    };
  });
  return {
    status: 'feedback',
    source: sourceOf(artifact),
    attempt: artifact.attempt!.id,
    receipt: receipt.id,
    feedback,
  };
}

function* queryItems(
  artifact: Artifact,
  { submission, tool, state }: Omit<Input<'query'>, 'artifact'>,
): Generator<QueryItem> {
  for (const {
    id,
    revision,
    source,
    instruction,
    reviews,
  } of artifact.submissions) {
    if (submission && id !== submission) continue;
    const context = {
      submission: id,
      revision,
      source,
      ...(instruction ? { instruction: instruction.text } : {}),
    };
    const instructionOutcome = instruction?.outcome;
    if (
      !tool &&
      instruction &&
      !instruction.cleared &&
      (!state || (instructionOutcome?.state ?? 'pending') === state)
    )
      yield { ...context, instructionOutcome };
    for (const review of reviews)
      if (
        (!tool || tool === review.tool) &&
        (!state || (review.outcome?.state ?? 'pending') === state)
      )
        yield {
          ...context,
          review: reviewContent(review),
          outcome: review.outcome,
          instructionOutcome,
        };
  }
}

export function queryView(
  artifact: Artifact,
  query: Omit<Input<'query'>, 'artifact'>,
): QueryResult {
  const limit = Math.max(1, Math.min(100, Number(query.limit ?? 25)));
  const cursor = Number(query.cursor ?? 0);
  const items = queryItems(artifact, query)
    .drop(cursor)
    .take(limit + 1)
    .toArray();
  return items.length > limit
    ? { items: items.slice(0, limit), next: String(cursor + limit) }
    : { items };
}
