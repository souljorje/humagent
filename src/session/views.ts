import { pendingReviews } from './reviews';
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
  const pending = pendingReviews(session);
  const ids = new Set(pending.map(({ id }) => id));
  return {
    ...detailsOf(session),
    pending,
    sent: session.reviews.filter(({ id }) => !ids.has(id)),
  };
}

function agentState(session: Session, waiting: boolean) {
  if (session.receipt?.started) return 'working';
  if (session.feedback.length) return 'sent';
  return waiting ? 'connected' : 'idle';
}

export function agentView(session: Session, waiting = false) {
  return {
    ...detailsOf(session),
    pending: pendingReviews(session).map(reviewContent),
    sent: session.feedback.map(({ id, reviewIds, revision, deliveries }) => ({
      id,
      reviewIds,
      revision,
      status: deliveries ? ('delivered' as const) : ('queued' as const),
    })),
    agent: agentState(session, waiting),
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
  const changeOrder = feedback
    .flatMap(({ reviews }) =>
      reviews.flatMap(({ id: reviewId, changes }) =>
        changes.map(({ id: changeId, order }) => ({
          reviewId,
          changeId,
          order,
        })),
      ),
    )
    .sort((a, b) => a.order - b.order)
    .map(({ reviewId, changeId }) => ({ reviewId, changeId }));
  return {
    status: 'feedback',
    source: sourceOf(session),
    receipt: session.receipt.id,
    feedback,
    changeOrder,
  };
}
