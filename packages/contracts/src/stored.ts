import * as z from 'zod/mini';

import type { Infer } from './infer';
import {
  type acquisition,
  instructionContent,
  instructionItemFields,
  itemEnvelope,
  reviewItemFields,
  storedState,
  submissionFields,
} from './item';
import {
  acceptance,
  at,
  blockToken,
  confirmIntent,
  count,
  draftVersion,
  identifier,
  itemId,
  operationId,
  sourceBinding,
} from './primitives';
import { draftOnly, marker, reviewContent, reviewEnvelope } from './review';

const lifecycle = {
  acquiredBy: z.optional(identifier),
  state: storedState,
};
const draftReview = z.strictObject({
  ...reviewEnvelope,
  ...draftOnly,
  content: reviewContent,
});
const storedItem = z.discriminatedUnion('kind', [
  z.strictObject({
    ...itemEnvelope,
    ...lifecycle,
    ...reviewItemFields,
    marker: z.optional(marker),
    content: reviewContent,
  }),
  z.strictObject({
    ...itemEnvelope,
    ...lifecycle,
    ...instructionItemFields,
    content: instructionContent,
  }),
]);

// The submission ID is its acceptance operation ID.
const submission = z.strictObject({
  ...submissionFields,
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
  itemIds: z.readonly(z.array(itemId)),
  instruction: z.optional(instructionContent.shape.text),
});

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
    item: itemId,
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
    items: z.readonly(z.array(storedItem)),
    submissions: z.readonly(z.array(submission)),
    operations: z.readonly(z.array(operationRecord)),
    attempt: z.optional(processingAttempt),
    attemptGeneration: count,
    changeOrder: count,
  }),
);

export const ARTIFACT_FORMAT = 17;
export const artifactFile = z.object({
  format: z.literal(ARTIFACT_FORMAT),
  artifact: storedArtifact,
});

export type OperationRecord = Infer<typeof operationRecord>;
export type ArtifactFile = Infer<typeof artifactFile>;
export type Artifact = Infer<typeof storedArtifact>;
export type Submission = Infer<typeof submission>;

export type DraftReview = Infer<typeof draftReview>;
export type StoredItem = Infer<typeof storedItem>;
export type ItemLifecycle = Pick<
  StoredItem,
  'acquiredBy' | 'conversation' | 'state'
>;
export type Acquisition = Infer<typeof acquisition>;
