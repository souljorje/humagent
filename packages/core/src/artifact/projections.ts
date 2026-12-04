import type { AgentView, QueryResult } from '@humagent/contracts/agent';
import type { AgentInput } from '@humagent/contracts/capabilities';
import type { OwnerView } from '@humagent/contracts/owner';
import type {
  AgentState,
  ItemProjection,
} from '@humagent/contracts/primitives';
import type { Review } from '@humagent/contracts/review';
import type { AcceptedReview, DraftReview } from '@humagent/contracts/stored';
import { ITEM_STATES } from '@humagent/shared';

import { isWithdrawable, type ItemEntry, retainedItems } from './items';
import {
  hasPendingItems,
  hasUnfinishedReceipts,
  processingItems,
  receiptId,
} from './receipts';
import type { Artifact, FeedbackDelivery, Submission } from './types';

function itemView({ lifecycle }: ItemEntry): ItemProjection {
  const { conversation, state } = lifecycle;
  const block = state.kind === 'blocked' ? state : undefined;
  const requestedAction = block && {
    block: block.block,
    humanRequired: block.humanRequired,
  };
  return {
    state: state.kind,
    conversation,
    decidedAt: 'at' in state ? state.at : undefined,
    expiresAt: state.kind === 'completed' ? state.expiresAt : undefined,
    withdrawable: isWithdrawable(lifecycle),
    requestedAction,
  };
}

function progressOf(entries: readonly ItemEntry[]) {
  const counts = Object.fromEntries(
    ITEM_STATES.map((state) => [state, 0]),
  ) as Record<(typeof ITEM_STATES)[number], number>;
  let needsAttention = 0;
  let waiting = 0;
  for (const {
    lifecycle: { state },
  } of entries) {
    counts[state.kind]++;
    if (state.kind === 'blocked') {
      if (state.humanRequired) needsAttention++;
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

function agentReview({
  id,
  draftVersion,
  content,
}: AcceptedReview): Review & Pick<AcceptedReview, 'draftVersion'> {
  return {
    id,
    draftVersion,
    ...content,
    changes: content.changes.toSorted((a, b) => a.order - b.order),
  };
}

function ownerDraft({ content, ...envelope }: DraftReview) {
  return { ...envelope, ...content };
}

function instructionText({ instruction }: Submission) {
  if (instruction?.lifecycle?.state.kind !== 'withdrawn')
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

function sentSubmissions(entries: readonly ItemEntry[]) {
  return [...Map.groupBy(entries, ({ submission }) => submission)].map(
    ([submission, group]) => ({
      id: submission.id,
      revision: submission.revision,
      reviewIds: group.flatMap(({ review }) => (review ? [review.id] : [])),
      progress: progressOf(group),
    }),
  );
}

export function ownerView(artifact: Artifact, at: number): OwnerView {
  const entries = retainedItems(artifact, at).toArray();
  return {
    ...detailsOf(artifact),
    instructionVersion: artifact.instructionVersion,
    progress: progressOf(entries),
    submissions: sentSubmissions(entries),
    pending: artifact.drafts.map(ownerDraft),
    sent: entries.flatMap((entry) => {
      if (!entry.review) return [];
      const { content, lifecycle: _lifecycle, ...envelope } = entry.review;
      return [
        {
          ...envelope,
          ...content,
          ...itemView(entry),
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
              ...itemView(entry),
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
  const entries = retainedItems(artifact, at).toArray();
  return {
    ...detailsOf(artifact),
    pending: artifact.drafts.map(
      ({ id, content: { tool, summary, context } }) => ({
        id,
        tool,
        summary,
        context,
      }),
    ),
    sent: sentSubmissions(entries),
    progress: progressOf(entries),
    agent: agentState(artifact, waiting),
    ...(artifact.attempt ? { attempt: artifact.attempt.id } : {}),
  };
}

export function deliveryView(
  artifact: Artifact,
  receipt: number,
  attempt: string,
): FeedbackDelivery {
  const groups = Map.groupBy(
    processingItems(artifact, { receipt, attempt }),
    ({ submission }) => submission,
  );
  const feedback = Array.from(groups, ([submission, group]) => {
    const { submission: id, ...context } = captured(submission);
    const instruction = group.find(({ item }) => item.kind === 'instruction');
    return {
      id,
      ...context,
      instructionItem: instruction && itemView(instruction),
      reviews: group.flatMap((entry) =>
        entry.review
          ? [{ ...agentReview(entry.review), ...itemView(entry) }]
          : [],
      ),
    };
  });
  return {
    status: 'feedback',
    source: sourceOf(artifact),
    attempt,
    receipt: receiptId(artifact.id, attempt, receipt),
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
  }: Omit<AgentInput<'query'>, 'artifact'>,
  at: number,
): QueryResult {
  const limit = Math.max(1, Math.min(100, Number(requested ?? 25)));
  const cursor = Number(start ?? 0);
  const page = retainedItems(artifact, at)
    .filter(
      (entry) =>
        (!submission || entry.submission.id === submission) &&
        (!tool || entry.review?.content.tool === tool),
    )
    .map((entry) => ({ entry, projection: itemView(entry) }))
    .filter(({ projection }) => !state || projection.state === state)
    .drop(cursor)
    .take(limit + 1)
    .toArray();
  const result = page.slice(0, limit).map(({ entry, projection }) => ({
    ...captured(entry.submission),
    ...(entry.review && {
      page: entry.review.content.context.page,
      revision: entry.review.content.context.revision,
      source: entry.review.content.context.source,
    }),
    ...projection,
    item: entry.item,
    review: entry.review && agentReview(entry.review),
  }));
  return page.length > limit
    ? { items: result, next: String(cursor + limit) }
    : { items: result };
}
