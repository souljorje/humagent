import * as z from 'zod/mini';

import {
  acceptedReviewFields,
  type acquisition,
  storedState,
  submissionFields,
} from './accepted-review';
import type { Infer } from './infer';
import {
  acceptance,
  at,
  blockToken,
  confirmIntent,
  count,
  draftVersion,
  identifier,
  operationId,
  reviewId,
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
const storedReview = z.strictObject({
  ...acceptedReviewFields,
  ...lifecycle,
  marker: z.optional(marker),
  content: reviewContent,
});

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
  reviewIds: z.readonly(z.array(reviewId)),
});

const agentClaim = z.readonly(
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
    review: reviewId,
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
    reviews: z.readonly(z.array(storedReview)),
    submissions: z.readonly(z.array(submission)),
    operations: z.readonly(z.array(operationRecord)),
    claim: z.optional(agentClaim),
    claimGeneration: count,
    changeOrder: count,
  }),
);

export const ARTIFACT_FORMAT = 18;
export const artifactFile = z.object({
  format: z.literal(ARTIFACT_FORMAT),
  artifact: storedArtifact,
});

export type OperationRecord = Infer<typeof operationRecord>;
export type ArtifactFile = Infer<typeof artifactFile>;
export type Artifact = Infer<typeof storedArtifact>;
export type Submission = Infer<typeof submission>;

export type DraftReview = Infer<typeof draftReview>;
export type StoredReview = Infer<typeof storedReview>;
export type ReviewLifecycle = Pick<
  StoredReview,
  'acquiredBy' | 'conversation' | 'state'
>;
export type Acquisition = Infer<typeof acquisition>;
export type AgentClaim = Infer<typeof agentClaim>;
