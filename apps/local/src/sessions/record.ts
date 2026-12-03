import { jsonValue, marker, review } from '@humagent/contracts/schemas';
import { cloneJson } from '@humagent/contracts/values';
import type { Feedback } from '@humagent/contracts/values';
import type { Session } from '@humagent/core/session';
import { ensure } from '@humagent/server/validation';
import * as z from 'zod/mini';

import { object } from '#local/validation';

export const FORMAT = 6;

const ids = z.array(z.string());
const count = z.int().check(z.gte(0));
const savedReview = z.intersection(
  review,
  z.object({
    draftVersion: z.int().check(z.gt(0)),
    key: z.optional(z.string()),
    marker: z.optional(marker),
    local: z.optional(jsonValue),
  }),
);
// Strict schemas refuse unknown fields, so `satisfies` makes them list every field.
const storedSession = z.strictObject({
  id: z.string(),
  title: z.string(),
  source: z.strictObject({
    kind: z.enum(['file', 'url']),
    value: z.string(),
    network: z.boolean(),
  }),
  sessionKey: z.string().check(z.regex(/^[\w-]+$/)),
  createdAt: z.int(),
  ended: z.boolean(),
  version: count,
  lastWriteAt: z.int(),
  reviews: z.array(savedReview),
  instruction: z.string(),
  feedback: z.array(
    z.strictObject({
      id: z.string(),
      revision: z.string(),
      instruction: z.optional(z.string()),
      reviewIds: ids,
      deliveries: count,
    } satisfies Record<keyof Feedback, unknown>),
  ),
  receipt: z.optional(z.strictObject({ id: z.string(), feedbackIds: ids })),
  completedReceipts: ids,
  supersededReceipts: ids,
  changeOrder: count,
} satisfies Record<keyof Session, unknown>);

function validateReferences({ reviews, feedback, receipt }: Session) {
  const reviewIds = new Set(reviews.map(({ id }) => id));
  const feedbackIds = new Set(feedback.map(({ id }) => id));
  const assignedReviews = feedback.flatMap(({ reviewIds }) => reviewIds);
  ensure(
    reviewIds.size === reviews.length &&
      feedbackIds.size === feedback.length &&
      assignedReviews.every((id) => reviewIds.has(id)) &&
      new Set(assignedReviews).size === assignedReviews.length &&
      (!receipt ||
        (receipt.feedbackIds.length > 0 &&
          new Set(receipt.feedbackIds).size === receipt.feedbackIds.length &&
          receipt.feedbackIds.every((id) => feedbackIds.has(id)))),
    'Invalid stored review or receipt references',
  );
}

export function readSession(file: unknown, id: string): Session {
  object(file, 'Session file');
  ensure(file.format === FORMAT, 'Unsupported session format');
  const value = file.session;
  object(value, 'Stored session');
  ensure(
    value.id === id && Array.isArray(value.reviews),
    'Invalid stored session',
  );
  // Match the request JSON guard for untrusted review data on disk.
  value.reviews.forEach((item: unknown) => cloneJson(item));
  const parsed = storedSession.safeParse(value);
  ensure(parsed.success, 'Invalid stored session');
  validateReferences(parsed.data);
  return parsed.data;
}
