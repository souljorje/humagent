import type {
  Change,
  ChangeInput,
  ReviewInput,
  Target,
} from '@humagent/contracts/review';
import { hasValidChangeTargets, LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { requireBoundedText } from './validate';

function ensureValidTarget(target: Target) {
  for (const field of ['id', 'selector', 'text'] as const)
    if (target[field] !== undefined)
      requireBoundedText(target[field], 'Target ' + field, LIMITS.text, true);
  if (target.anchor) {
    ensure(target.anchor.quote?.length, 'Text anchor needs a quote');
    for (const field of ['quote', 'prefix', 'suffix'] as const) {
      const value = target.anchor[field];
      if (value !== undefined)
        requireBoundedText(value, 'Anchor ' + field, LIMITS.text, true);
    }
  }
}

function ensureValidReview(review: ReviewInput) {
  ensure(
    review.tool.length <= LIMITS.key && /^[a-z][a-z0-9-]*$/.test(review.tool),
    'Invalid tool',
  );
  const { targets, changes, summary, context, data } = review;
  targets.forEach(ensureValidTarget);
  ensure(hasValidChangeTargets(review), 'Change target must index a target');
  const ids = new Set<string>();
  for (const change of changes) {
    requireBoundedText(change.id, 'Change ID', LIMITS.key);
    requireBoundedText(change.type, 'Change type', LIMITS.key);
    ensure(!ids.has(change.id), 'Duplicate change ID');
    ids.add(change.id);
  }
  requireBoundedText(summary.title, 'Summary title', LIMITS.text);
  if (summary.comment !== undefined)
    requireBoundedText(summary.comment, 'Comment', LIMITS.comment, true);
  for (const item of summary.items)
    requireBoundedText(item.label, 'Summary label', LIMITS.text);
  requireBoundedText(context.page, 'Page', LIMITS.text);
  requireBoundedText(context.revision, 'Revision', LIMITS.key);
  if (context.title !== undefined)
    requireBoundedText(context.title, 'Page title', LIMITS.text, true);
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

export function requireValidReview<T extends ReviewInput>(review: T): T {
  ensureValidReview(review);
  return review;
}

export function isEqualJson(a: unknown, b: unknown): boolean {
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
        (value, index) =>
          Object.hasOwn(b, index) && isEqualJson(value, b[index]),
      )
    );
  if (Array.isArray(b)) return false;
  const left = a as Readonly<Record<string, unknown>>;
  const right = b as Readonly<Record<string, unknown>>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && isEqualJson(left[key], right[key]),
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
      old && isEqualJson(old.value, change.value) ? old.order : ++changeOrder;
    return { ...change, order };
  });
  return { changes: ordered, changeOrder };
}
