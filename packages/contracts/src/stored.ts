import * as z from 'zod/mini';

import type { Infer } from './infer';
import {
  acceptance,
  at,
  blockToken,
  confirmIntent,
  conversation,
  count,
  draftVersion,
  identifier,
  itemSelector,
  operationId,
  requestedAction,
  sourceBinding,
} from './primitives';
import { draftOnly, reviewContent, reviewEnvelope } from './review';

const acquisition = z.strictObject({
  attempt: identifier,
  receipt: z.int().check(z.positive()),
});
const storedItemState = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('queued') }),
  z.strictObject({ kind: z.literal('processing'), acquisition }),
  z.strictObject({
    kind: z.literal('blocked'),
    at,
    ...requestedAction.shape,
    acquisition: z.optional(acquisition),
  }),
  z.strictObject({
    kind: z.literal('completed'),
    at,
    expiresAt: at,
  }),
  z.strictObject({
    kind: z.literal('failed'),
    at,
  }),
  z.strictObject({ kind: z.literal('withdrawn'), at }),
]);
const lifecycle = z.strictObject({
  acquiredBy: z.optional(identifier),
  conversation,
  state: storedItemState,
});

const draftReview = z.strictObject({
  ...reviewEnvelope,
  ...draftOnly,
  content: reviewContent,
});
const acceptedReview = z.strictObject({
  ...reviewEnvelope,
  content: reviewContent,
  lifecycle,
});

const submission = z.readonly(
  z.strictObject({
    id: acceptance.shape.operation,
    revision: acceptance.shape.revision,
    page: acceptance.shape.page,
    intent: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('send'),
        checked: acceptance.shape.checked,
        instructionVersion: acceptance.shape.instructionVersion,
      }),
      z.strictObject({
        kind: z.literal('confirm'),
        previous: z.optional(draftVersion),
      }),
    ]),
    source: sourceBinding,
    reviews: z.readonly(z.array(acceptedReview)),
    instruction: z.optional(
      z.strictObject({
        text: z.string().check(z.minLength(1)),
        lifecycle: z.optional(lifecycle),
      }),
    ),
  }),
);
const processingAttempt = z.readonly(
  z.strictObject({
    id: identifier,
    receiptCount: count,
  }),
);

const operationHeader = { id: operationId, at };
const operationRecord = z.discriminatedUnion('kind', [
  z.strictObject({
    ...operationHeader,
    kind: z.literal('send'),
    submission: operationId,
  }),
  z.strictObject({
    ...operationHeader,
    kind: z.literal('confirm'),
    intent: confirmIntent,
    review: draftVersion,
  }),
  z.strictObject({
    ...operationHeader,
    kind: z.literal('reply'),
    item: itemSelector,
    block: blockToken,
  }),
]);

const storedArtifact = z.readonly(
  z.strictObject({
    id: identifier,
    title: z.string(),
    source: sourceBinding,
    sessionKey: z.string().check(z.regex(/^[\w-]+$/)),
    createdAt: z.int(),
    version: count,
    drafts: z.readonly(z.array(draftReview)),
    instruction: z.string(),
    instructionVersion: count,
    submissions: z.readonly(z.array(submission)),
    operations: z.readonly(z.array(operationRecord)),
    attempt: z.optional(processingAttempt),
    attemptGeneration: count,
    changeOrder: count,
  }),
);

export const ARTIFACT_FORMAT = 16;
export const artifactFile = z.object({
  format: z.literal(ARTIFACT_FORMAT),
  artifact: storedArtifact,
});

export type OperationRecord = Infer<typeof operationRecord>;
export type ArtifactFile = Infer<typeof artifactFile>;
export type Artifact = Infer<typeof storedArtifact>;
export type Submission = Infer<typeof submission>;

export type DraftReview = Infer<typeof draftReview>;
export type AcceptedReview = Infer<typeof acceptedReview>;
export type ItemLifecycle = Infer<typeof lifecycle>;
export type Acquisition = Infer<typeof acquisition>;
