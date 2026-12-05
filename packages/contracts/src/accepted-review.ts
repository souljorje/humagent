import * as z from 'zod/mini';

import {
  acceptance,
  at,
  conversation,
  draftVersion,
  identifier,
  operationId,
  requestedAction,
  reviewId,
  sourceBinding,
} from './primitives';
import { wireReviewContent } from './review';

export const acceptedReviewFields = {
  id: reviewId,
  draftVersion: draftVersion.shape.version,
  submission: operationId,
  conversation,
};

const processing = z.strictObject({ kind: z.literal('processing') });
const blocked = z.strictObject({
  kind: z.literal('blocked'),
  at,
  ...requestedAction.shape,
});
const stableStates = [
  z.strictObject({ kind: z.literal('queued') }),
  z.strictObject({ kind: z.literal('completed'), at, expiresAt: at }),
  z.strictObject({ kind: z.literal('failed'), at }),
  z.strictObject({ kind: z.literal('withdrawn'), at }),
] as const;

export const acquisition = z.strictObject({
  claim: identifier,
  receipt: z.int().check(z.positive()),
});
export const storedState = z.discriminatedUnion('kind', [
  ...stableStates,
  z.strictObject({ ...processing.shape, acquisition }),
  z.strictObject({ ...blocked.shape, acquisition: z.optional(acquisition) }),
]);

const projectedState = z.discriminatedUnion('kind', [
  ...stableStates,
  processing,
  blocked,
]);
export const projectedReview = z.strictObject({
  ...acceptedReviewFields,
  state: projectedState,
  content: wireReviewContent,
});

export const submissionFields = {
  id: operationId,
  page: acceptance.shape.page,
  revision: acceptance.shape.revision,
  source: sourceBinding,
  instruction: z.optional(z.string().check(z.minLength(1))),
};
