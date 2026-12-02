import { errorMessage } from '@/shared/errors';
import { cloneJson } from '@/shared/json';
import { LIMITS } from '@/shared/limits';

import {
  type Change,
  type ChangeInput,
  DRAFT_EDIT_FIELDS,
  type DraftPatch,
  type ReviewData,
  type ReviewInput,
  type Session,
  type Target,
} from './types';
import { ensure, Failure, text } from './validate';

export function readJson<T>(value: T): T {
  try {
    return cloneJson(value);
  } catch (error) {
    throw new Failure('INVALID_INPUT', errorMessage(error));
  }
}

function validateTarget(target: Target) {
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

export function hasValidChangeTargets({
  changes,
  targets,
}: Pick<ReviewInput, 'changes' | 'targets'>) {
  return changes.every(
    ({ target }) =>
      Number.isInteger(target) && target >= 0 && target < targets.length,
  );
}

function validateReview(review: ReviewData) {
  ensure(
    review.tool.length <= LIMITS.key && /^[a-z][a-z0-9-]*$/.test(review.tool),
    'Invalid tool',
  );
  const { targets, changes, summary, context, data } = review;
  targets.forEach(validateTarget);
  ensure(hasValidChangeTargets(review), 'Change target must index a target');
  const ids = new Set<string>();
  for (const change of changes) {
    text(change.id, 'Change ID', LIMITS.key);
    text(change.type, 'Change type', LIMITS.key);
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
  input: DraftPatch,
): ReviewData {
  const patch = readJson(input);
  const fields = Object.keys(patch);
  ensure(fields.length, 'Draft edit requires a field');
  ensure(
    fields.every((key) => Object.hasOwn(DRAFT_EDIT_FIELDS, key)),
    'Invalid draft edit field',
  );
  const review = { ...previous, ...patch };
  validateReview(review);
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

export function sentReviewIds(session: Session) {
  return new Set(session.feedback.flatMap((feedback) => feedback.reviewIds));
}

export function pendingReviews(session: Session) {
  const sent = sentReviewIds(session);
  return session.reviews.filter(({ id }) => !sent.has(id));
}
