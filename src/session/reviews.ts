import { cloneJson } from '@/shared/json';
import { LIMITS } from '@/shared/limits';

import type {
  Change,
  ChangeInput,
  PageResolution,
  ReviewData,
  ReviewInput,
  SavedReview,
  Session,
  Target,
} from './types';
import { ensure, text } from './validate';

export function readJson<T>(value: T): T {
  try {
    return cloneJson(value);
  } catch (error) {
    ensure(false, (error as Error).message);
  }
}

function validateTarget(target: Target) {
  ensure(target.found === undefined, 'Target resolution belongs to Send');
  for (const field of ['id', 'selector', 'text'] as const)
    if (target[field] !== undefined)
      text(target[field], 'Target ' + field, LIMITS.text, true);
  if (target.anchor) {
    ensure(target.anchor.quote?.length, 'Text anchor needs a quote');
    for (const field of ['quote', 'prefix', 'suffix'] as const) {
      const value = target.anchor[field];
      if (value !== undefined)
        text(value, 'Anchor ' + field, LIMITS.text, true);
    }
  }
}

function validateReview(
  review: ReviewData,
  recordedTargets?: ReviewData['targets'],
) {
  ensure(
    review.tool.length <= LIMITS.key && /^[a-z][a-z0-9-]*$/.test(review.tool),
    'Invalid tool',
  );
  const { targets, changes, summary, context, data } = review;
  // A retained target can contain locator data from a legacy tool.
  if (targets !== recordedTargets) targets.forEach(validateTarget);
  const ids = new Set<string>();
  for (const change of changes) {
    text(change.id, 'Change ID', LIMITS.key);
    text(change.type, 'Change type', LIMITS.key);
    ensure(
      change.target >= 0 && change.target < targets.length,
      'Change target must index a target',
    );
    ensure(!ids.has(change.id), 'Duplicate change ID');
    ids.add(change.id);
  }
  text(summary.title, 'Summary title', LIMITS.text);
  if (summary.comment !== undefined)
    text(summary.comment, 'Comment', LIMITS.comment, true);
  for (const item of summary.items)
    text(item.label, 'Summary label', LIMITS.text);
  text(context.page, 'Page', LIMITS.text);
  text(context.revision, 'Revision', LIMITS.key);
  if (context.title !== undefined)
    text(context.title, 'Page title', LIMITS.text, true);
  if (context.viewport) {
    const { width, height, pixelRatio } = context.viewport;
    ensure(
      width >= 0 && height >= 0 && (pixelRatio === undefined || pixelRatio > 0),
      'Invalid viewport',
    );
  }
  ensure(
    targets.length ||
      data !== undefined ||
      summary.comment?.trim() ||
      summary.items.length,
    'Each review needs a target, data, or summary content',
  );
}

export function readReview(review: ReviewInput): ReviewInput {
  const copy = readJson(review);
  validateReview(copy);
  return copy;
}

export function readReviewEdit(
  previous: ReviewData,
  input: Partial<Omit<ReviewInput, 'tool'>>,
): ReviewData {
  const patch = readJson(input);
  ensure(Object.keys(patch).length, 'Draft edit requires a field');
  const review = { ...previous, ...patch };
  validateReview(review, previous.targets);
  return review;
}

function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  )
    return false;
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every(
        (value, index) => Object.hasOwn(b, index) && equalJson(value, b[index]),
      )
    );
  if (Array.isArray(b)) return false;
  const left = a as Readonly<Record<string, unknown>>;
  const right = b as Readonly<Record<string, unknown>>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && equalJson(left[key], right[key]),
    )
  );
}

export function orderChanges(
  changes: readonly ChangeInput[],
  previous: readonly Change[],
  lastOrder: number,
) {
  const byId = new Map(previous.map((change) => [change.id, change]));
  let changeOrder = lastOrder;
  const ordered = changes.map((change): Change => {
    const old = byId.get(change.id);
    const order =
      old && equalJson(old.value, change.value) ? old.order : ++changeOrder;
    return { ...change, order };
  });
  return { changes: ordered, changeOrder };
}

export function pendingReviews(session: Session) {
  const sent = new Set(
    session.feedback.flatMap((feedback) => feedback.reviewIds),
  );
  return session.reviews.filter(({ id }) => !sent.has(id));
}

export function markMissingTargets(
  review: SavedReview,
  revision: string,
  resolution?: PageResolution,
) {
  if (
    resolution?.revision !== revision ||
    resolution.page !== review.context.page
  )
    return review;
  if (!Object.hasOwn(resolution.reviews, review.id)) return review;
  const entry = resolution.reviews[review.id];
  if (
    !entry ||
    entry.draftVersion !== review.draftVersion ||
    entry.revision !== review.context.revision ||
    !entry.unresolved.length ||
    entry.unresolved.some(
      (index) => index < 0 || index >= review.targets.length,
    )
  )
    return review;

  // Unlisted indexes are found in a complete lookup and unknown in a partial one.
  // Only explicit misses need a stored flag in either case.
  const missing = new Set(entry.unresolved);
  return {
    ...review,
    targets: review.targets.map((target, index) =>
      missing.has(index) ? { ...target, found: false as const } : target,
    ),
  };
}
