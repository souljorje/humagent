import type {
  AgentReview,
  AgentView,
  QueryResult,
  SubmissionContext,
} from '@humagent/contracts/agent';
import type { AgentInput } from '@humagent/contracts/capabilities';
import type { OwnerReview, OwnerView } from '@humagent/contracts/owner';
import type { AgentState } from '@humagent/contracts/primitives';
import type { DraftReview, StoredReview } from '@humagent/contracts/stored';
import {
  DEFAULT_QUERY_PAGE,
  instructionTool,
  LIMITS,
  REVIEW_STATES,
} from '@humagent/shared';

import { ensure } from '#errors';

import {
  hasPendingReviews,
  hasUnfinishedReceipts,
  processingReviews,
  receiptId,
} from './receipts';
import {
  instructionText,
  isReviewExpired,
  isReviewWithdrawable,
  retainedReviews,
} from './review-lifecycle';
import { sourceIdentity } from './sources';
import type { Artifact, FeedbackDelivery } from './types';

export function reviewStateView({ state }: StoredReview): AgentReview['state'] {
  if (state.kind === 'processing') return { kind: state.kind };
  if (state.kind === 'blocked') {
    const { acquisition: _, ...blocked } = state;
    return blocked;
  }
  return state;
}

function reviewView(review: StoredReview): AgentReview {
  const { id, submission, draftVersion, conversation, content } = review;
  const envelope = {
    id,
    submission,
    draftVersion,
    conversation,
    state: reviewStateView(review),
  };
  if (content.tool !== instructionTool.id || review.state.kind !== 'withdrawn')
    return { ...envelope, content };
  const { comment: _, ...summary } = content.summary;
  return { ...envelope, content: { ...content, summary } };
}

function ownerReviewView(review: StoredReview): OwnerReview {
  return {
    ...reviewView(review),
    withdrawable: isReviewWithdrawable(review),
    ...(review.marker ? { marker: review.marker } : {}),
  };
}

function agentReviewView(review: StoredReview): AgentReview {
  const view = reviewView(review);
  const { content } = view;
  return {
    ...view,
    content: {
      ...content,
      changes: content.changes.toSorted((a, b) => a.order - b.order),
    },
  };
}

function progressOf(reviews: Iterable<StoredReview>) {
  const counts = Object.fromEntries(
    REVIEW_STATES.map((state) => [state, 0]),
  ) as Record<(typeof REVIEW_STATES)[number], number>;
  let needsAttention = 0;
  let waiting = 0;
  let total = 0;
  for (const { state } of reviews) {
    total++;
    counts[state.kind]++;
    if (state.kind === 'blocked') {
      if (state.humanRequired) needsAttention++;
      else waiting++;
    }
  }
  return { ...counts, total, needsAttention, waiting };
}

export function artifactProgress(artifact: Artifact, at: number) {
  return progressOf(retainedReviews(artifact, at));
}

function detailsOf(artifact: Artifact) {
  const { id, title, createdAt } = artifact;
  return {
    id,
    title,
    createdAt,
    source: sourceIdentity(artifact.source),
  };
}

function ownerDraft({ content, ...envelope }: DraftReview) {
  return { ...envelope, ...content };
}

function summarizeSubmissions(
  artifact: Artifact,
  reviews: readonly StoredReview[],
) {
  const groups = Map.groupBy(reviews, ({ submission }) => submission);
  return artifact.submissions.flatMap(({ id, revision }) => {
    const group = groups.get(id);
    return group
      ? [
          {
            id,
            revision,
            reviewIds: group.map((review) => review.id),
            progress: progressOf(group),
          },
        ]
      : [];
  });
}

export function ownerView(artifact: Artifact, at: number): OwnerView {
  const reviews = retainedReviews(artifact, at).toArray();
  return {
    ...detailsOf(artifact),
    instruction: artifact.instruction,
    instructionVersion: artifact.instructionVersion,
    progress: progressOf(reviews),
    submissions: summarizeSubmissions(artifact, reviews),
    drafts: artifact.drafts.map(ownerDraft),
    reviews: reviews.map(ownerReviewView),
  };
}

export function projectAgentState(
  artifact: Artifact,
  listening: boolean,
): AgentState {
  if (hasUnfinishedReceipts(artifact)) return 'working';
  if (hasPendingReviews(artifact)) return 'queued';
  return listening ? 'listening' : 'idle';
}

export function agentView(
  artifact: Artifact,
  listening: boolean,
  at: number,
): AgentView {
  const reviews = retainedReviews(artifact, at).toArray();
  return {
    ...detailsOf(artifact),
    submissions: summarizeSubmissions(artifact, reviews),
    progress: progressOf(reviews),
    agent: projectAgentState(artifact, listening),
    ...(artifact.claim ? { claim: artifact.claim.id } : {}),
  };
}

function submissionContexts(
  artifact: Artifact,
  reviews: readonly StoredReview[],
): SubmissionContext[] {
  const groups = Map.groupBy(reviews, ({ submission }) => submission);
  const instructions = new Map<string, string>();
  for (const review of artifact.reviews) {
    if (!groups.has(review.submission)) continue;
    const text = instructionText(review);
    if (text !== undefined) instructions.set(review.submission, text);
  }
  return artifact.submissions.flatMap(
    ({ id, revision, source, page, instruction }) => {
      const group = groups.get(id);
      if (!group) return [];
      const context = { id, revision, source, page };
      const text = instruction ?? instructions.get(id);
      return [
        text !== undefined &&
        !group.some((review) => instructionText(review) !== undefined)
          ? { ...context, instruction: text }
          : context,
      ];
    },
  );
}

export function deliveryView(
  artifact: Artifact,
  receipt: number,
  claim: string,
): FeedbackDelivery {
  const reviews = processingReviews(artifact, { receipt, claim }).toArray();
  return {
    status: 'feedback',
    source: sourceIdentity(artifact.source),
    claim,
    receipt: receiptId(artifact.id, claim, receipt),
    reviews: reviews.map(agentReviewView),
    submissions: submissionContexts(artifact, reviews),
  };
}

export function queryView(
  artifact: Artifact,
  {
    submission,
    tool,
    state,
    limit: requested,
    cursor,
  }: Omit<AgentInput<'query'>, 'artifact'>,
  at: number,
): QueryResult {
  const limit = Math.max(
    1,
    Math.min(LIMITS.queryPage, Number(requested ?? DEFAULT_QUERY_PAGE)),
  );
  const position =
    cursor === undefined
      ? -1
      : artifact.reviews.findIndex((review) => review.id === cursor);
  ensure(
    cursor === undefined || position !== -1,
    'The query cursor review is missing. Start the query again without a cursor.',
    'INVALID_INPUT',
  );
  const page = artifact.reviews
    .values()
    .drop(position + 1)
    .filter(
      (review) =>
        !isReviewExpired(review, at) &&
        (!submission || review.submission === submission) &&
        (!tool || review.content.tool === tool) &&
        (!state || review.state.kind === state),
    )
    .take(limit + 1)
    .toArray();
  const reviews = page.slice(0, limit);
  return {
    reviews: reviews.map(agentReviewView),
    submissions: submissionContexts(artifact, reviews),
    ...(page.length > limit ? { next: reviews.at(-1)!.id } : {}),
  };
}
