import * as z from 'zod/mini';

import { jsonValue, marker, review } from '@/protocol/schemas';
import { appOrigin, tryAppUrl } from '@/server/app-url';
import { migrateSession, type Session } from '@/session';
import { cloneJson } from '@/shared/json';
import { ensure, object } from '@/shared/validate';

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
const storedSession = z.strictObject({
  id: z.string(),
  title: z.string(),
  source: z.strictObject({
    kind: z.enum(['file', 'url']),
    value: z.string(),
    root: z.optional(z.string()),
    network: z.boolean(),
  }),
  sessionKey: z.string().check(z.regex(/^[\w-]+$/)),
  pagePath: z.optional(z.string()),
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
    }),
  ),
  receipt: z.optional(z.strictObject({ id: z.string(), feedbackIds: ids })),
  completedReceipts: ids,
  supersededReceipts: ids,
  changeOrder: count,
});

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

function canonicalAppSession(session: Session, upstream: URL): Session {
  const reviews = session.reviews.map((review) => {
    const savedPage = review.context.page;
    const page = tryAppUrl(savedPage);
    if (page?.origin !== upstream.origin) return review;
    const fragment = savedPage.indexOf('#');
    if (fragment !== -1) page.hash = savedPage.slice(fragment);
    return page.href !== savedPage
      ? { ...review, context: { ...review.context, page: page.href } }
      : review;
  });
  return {
    ...session,
    source: { kind: 'url', value: appOrigin(upstream.href), network: true },
    reviews,
  };
}

/** Older formats predate one session for each app origin. Current files are canonical. */
function migrateFile(file: unknown, modified: number) {
  const session = migrateSession(file, modified);
  const upstream =
    session.source.kind === 'url' && tryAppUrl(session.source.value);
  return upstream ? canonicalAppSession(session, upstream) : session;
}

export function readSession(
  file: unknown,
  id: string,
  modified: number,
): Session {
  object(file, 'Session file');
  const value =
    file.format === FORMAT ? file.session : migrateFile(file, modified);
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
  const {
    pagePath: _,
    source: { root: __, ...source },
    ...session
  } = parsed.data;
  return { ...session, source };
}
