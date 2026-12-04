import * as z from 'zod/mini';

import {
  acceptance,
  at,
  conversation,
  identifier,
  itemId,
  operationId,
  requestedAction,
  sourceBinding,
} from './primitives';
import { reviewId, wireReviewContent } from './review';

export const itemEnvelope = {
  id: itemId,
  submission: operationId,
  conversation,
};
export const reviewItemFields = {
  kind: z.literal('review'),
  draftVersion: reviewId.draftVersion,
};
export const instructionItemFields = { kind: z.literal('instruction') };
export const instructionContent = z.strictObject({
  text: z.string().check(z.minLength(1)),
});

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
  attempt: identifier,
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
const projectedEnvelope = { ...itemEnvelope, state: projectedState };
export const projectedReview = z.strictObject({
  ...projectedEnvelope,
  ...reviewItemFields,
  content: wireReviewContent,
});
export const projectedInstruction = z.strictObject({
  ...projectedEnvelope,
  ...instructionItemFields,
  content: z.partial(instructionContent),
});

export const submissionFields = {
  id: operationId,
  page: acceptance.shape.page,
  revision: acceptance.shape.revision,
  source: sourceBinding,
};
