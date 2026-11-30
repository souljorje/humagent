import { cloneJson } from '@/shared/json';
import { LIMITS } from '@/shared/limits';
import type {
  Change,
  ChangeInput,
  PageResolution,
  Review,
  ReviewInput,
  SavedReview,
  Session,
} from './types';
import { ensure, object, text } from './validate';

export function readJson<T>(value: T): T {
  try {
    return cloneJson(value);
  } catch (error) {
    ensure(false, (error as Error).message);
  }
}

export function fields(value: unknown, allowed: string, name: string) {
  object(value, name);
  const names = allowed.split(' ');
  ensure(
    Object.keys(value).every((key) => names.includes(key)),
    `Unsupported ${name.toLowerCase()} field`,
  );
}

function validateTarget(target: ReviewInput['targets'][number]) {
  object(target, 'Target');
  ensure(target.found === undefined, 'Target resolution belongs to Send');
  for (const field of ['id', 'selector', 'text'] as const)
    if (target[field] !== undefined)
      text(target[field], 'Target ' + field, LIMITS.text, true);
  if (target.anchor !== undefined) {
    object(target.anchor, 'Text anchor');
    text(target.anchor.quote, 'Anchor quote', LIMITS.text, true);
    for (const field of ['prefix', 'suffix'] as const)
      if (target.anchor[field] !== undefined)
        text(target.anchor[field], 'Anchor ' + field, LIMITS.text, true);
    for (const field of ['start', 'end'] as const) {
      const value = target.anchor[field];
      ensure(
        value === undefined ||
          (typeof value === 'number' &&
            Number.isSafeInteger(value) &&
            value >= 0),
        'Invalid text anchor offset',
      );
    }
  }
  if (target.point !== undefined) {
    object(target.point, 'Target point');
    ensure(
      Number.isFinite(target.point.x) && Number.isFinite(target.point.y),
      'Invalid target point',
    );
  }
}

function validateSummary(summary: ReviewInput['summary']) {
  fields(summary, 'title items comment', 'Summary');
  text(summary.title, 'Summary title', LIMITS.text);
  if (summary.comment !== undefined)
    text(summary.comment, 'Comment', LIMITS.comment, true);
  ensure(Array.isArray(summary.items), 'Summary items must be an array');
  for (const item of summary.items) {
    fields(item, 'label value oldValue', 'Summary item');
    text(item.label, 'Summary label', LIMITS.text);
    ensure(Object.hasOwn(item, 'value'), 'Summary item requires a value');
  }
}

function validateReview(
  review: ReviewInput,
  recordedTargets?: ReviewInput['targets'],
) {
  ensure(
    typeof review.tool === 'string' &&
      review.tool.length <= LIMITS.key &&
      /^[a-z][a-z0-9-]*$/.test(review.tool),
    'Invalid tool',
  );
  const { targets, changes, summary, context, data } = review;
  ensure(Array.isArray(targets), 'Targets must be an array');
  // A retained target can contain locator data from a legacy tool.
  if (targets !== recordedTargets) targets.forEach(validateTarget);
  ensure(Array.isArray(changes), 'Changes must be an array');
  const ids = new Set<string>();
  for (const change of changes) {
    fields(change, 'id type target value oldValue', 'Change');
    text(change.id, 'Change ID', LIMITS.key);
    text(change.type, 'Change type', LIMITS.key);
    ensure(
      Number.isSafeInteger(change.target) &&
        change.target >= 0 &&
        change.target < targets.length,
      'Change target must index a target',
    );
    ensure(Object.hasOwn(change, 'value'), 'Change requires a value');
    ensure(!ids.has(change.id), 'Duplicate change ID');
    ids.add(change.id);
  }
  validateSummary(summary);
  fields(context, 'page revision title viewport sourceHints', 'Context');
  text(context.page, 'Page', LIMITS.text);
  text(context.revision, 'Revision', LIMITS.key);
  if (context.title !== undefined)
    text(context.title, 'Page title', LIMITS.text, true);
  if (context.viewport !== undefined) {
    fields(context.viewport, 'width height zoom', 'Viewport');
    const { width, height, zoom } = context.viewport;
    ensure(
      Number.isFinite(width) &&
        width >= 0 &&
        Number.isFinite(height) &&
        height >= 0 &&
        (zoom === undefined || (Number.isFinite(zoom) && zoom > 0)),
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
  fields(copy, 'tool targets changes summary context data', 'Review');
  validateReview(copy);
  return copy;
}

export function readReviewEdit(
  previous: ReviewInput,
  input: Partial<Omit<ReviewInput, 'tool'>>,
): ReviewInput {
  const patch = readJson(input);
  fields(patch, 'targets changes summary context data', 'Draft edit');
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

function resolutionFor(
  review: Review,
  resolution?: PageResolution,
  revision = resolution?.revision,
) {
  if (resolution?.page !== review.context.page) return undefined;
  const result =
    resolution.revision === revision &&
    Object.hasOwn(resolution.reviews, review.id)
      ? resolution.reviews[review.id]
      : undefined;
  return review.targets.map((target, index) => {
    const match = result?.targets[index];
    if (
      result?.revision === review.context.revision &&
      match &&
      equalJson(target, match.target)
    )
      return match.found;
  });
}

/** The caller keeps explicit checkbox choices and supplies the resolution of each target. */
export function draftSelection(
  review: Review,
  resolution?: PageResolution,
  checked?: boolean,
) {
  const missing =
    resolutionFor(review, resolution)?.some((found) => found !== true) ?? false;
  return { checked: checked ?? !missing, missing };
}

export function markMissingTargets(
  review: SavedReview,
  revision: string,
  resolution?: PageResolution,
) {
  const found = resolutionFor(review, resolution, revision);
  if (!found?.includes(false)) return review;
  return {
    ...review,
    targets: review.targets.map((target, index): TargetWithResolution =>
      found[index] === false ? { ...target, found: false } : target,
    ),
  };
}

type TargetWithResolution = Review['targets'][number];
