import { pendingReviews, sentReviewIds } from './reviews';
import type { Delivery, Review, SavedReview, Session } from './types';

function sourceOf({ source }: Session) {
  return { kind: source.kind, value: source.value };
}

function detailsOf(session: Session) {
  const { id, title, createdAt, ended, instruction } = session;
  return {
    id,
    title,
    createdAt,
    ended,
    instruction,
    source: sourceOf(session),
  };
}

function reviewContent({
  id,
  tool,
  targets,
  changes,
  summary,
  context,
  data,
}: SavedReview): Review {
  return {
    id,
    tool,
    targets,
    changes,
    summary,
    context,
    ...(data === undefined ? {} : { data }),
  };
}

export function ownerView(session: Session) {
  const sentIds = sentReviewIds(session);
  const pending: SavedReview[] = [];
  const sent: SavedReview[] = [];
  for (const review of session.reviews) {
    if (sentIds.has(review.id)) sent.push(review);
    else pending.push(review);
  }
  return {
    ...detailsOf(session),
    hasUnfinishedFeedback: session.feedback.length > 0,
    pending,
    sent,
  };
}

/** What the owner sees of the agent: no agent, waiting, holding unfinished feedback, or working on it. */
export const AGENT_STATES = ['idle', 'connected', 'sent', 'working'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export function agentState(
  session: Session,
  waiting: boolean,
  working: boolean,
): AgentState {
  if (working) return 'working';
  if (session.feedback.length) return 'sent';
  return waiting ? 'connected' : 'idle';
}

export function canSend(session: Session, waiting: boolean) {
  return !session.ended && (waiting || session.feedback.length > 0);
}

export function agentView(session: Session, waiting = false, working = false) {
  return {
    ...detailsOf(session),
    pending: pendingReviews(session).map(reviewContent),
    sent: session.feedback.map(({ id, reviewIds, revision, deliveries }) => ({
      id,
      reviewIds,
      revision,
      status: deliveries ? ('delivered' as const) : ('queued' as const),
    })),
    agent: agentState(session, waiting, working),
  };
}

function deliveredReview(saved: SavedReview): Review {
  const { changes, data, ...review } = reviewContent(saved);
  return {
    ...review,
    changes: changes.toSorted((a, b) => a.order - b.order),
    ...(changes.length || data === undefined ? {} : { data }),
  };
}

export function deliveryView(session: Session): Delivery | undefined {
  if (!session.receipt) return undefined;
  const batches = new Map(session.feedback.map((item) => [item.id, item]));
  const reviews = new Map(session.reviews.map((item) => [item.id, item]));
  const feedback = session.receipt.feedbackIds.map((id) => {
    const { reviewIds, ...item } = batches.get(id)!;
    return {
      ...item,
      reviews: reviewIds.map((id) => deliveredReview(reviews.get(id)!)),
    };
  });
  return {
    status: 'feedback',
    source: sourceOf(session),
    receipt: session.receipt.id,
    feedback,
  };
}
