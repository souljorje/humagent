import {
  ALREADY_PROCESSED,
  OPERATION_EXPIRED,
} from '@humagent/shared/operation-id';
import * as z from 'zod/mini';

import { projectedReview } from './accepted-review';
import type { Infer } from './infer';
import {
  agentState,
  artifactView,
  blockToken,
  count,
  draftVersion,
  operationId,
  progress,
  reviewId,
  submissionSummary,
} from './primitives';
import { draftOnly, marker, reviewContent, reviewEnvelope } from './review';

const ownerDraft = z.safeExtend(reviewContent, {
  ...reviewEnvelope,
  ...draftOnly,
});

const ownerReview = z.extend(projectedReview, {
  marker: z.optional(marker),
  withdrawable: z.boolean(),
});
export type OwnerReview = Infer<typeof ownerReview>;

const ownerViewObject = z.extend(artifactView, {
  instructionVersion: count,
  progress,
  submissions: z.array(submissionSummary),
  reviews: z.array(ownerReview),
  pending: z.array(ownerDraft),
});
export interface OwnerView extends Infer<typeof ownerViewObject> {}
const ownerView: z.ZodMiniType<OwnerView> = ownerViewObject;
const ownerSnapshotObject = z.object({ version: count, artifact: ownerView });
export interface OwnerSnapshot extends Infer<typeof ownerSnapshotObject> {}
export const ownerSnapshot: z.ZodMiniType<OwnerSnapshot> = ownerSnapshotObject;

const reviewResultObject = z.extend(ownerSnapshotObject, {
  reviewId: z.string(),
});
export interface ReviewResult extends Infer<typeof reviewResultObject> {}
export const reviewResult: z.ZodMiniType<ReviewResult> = reviewResultObject;
const processed = z.extend(ownerSnapshotObject, {
  status: z.literal(ALREADY_PROCESSED),
});
const expired = z.extend(ownerSnapshotObject, {
  status: z.literal(OPERATION_EXPIRED),
});
const acknowledged = { status: z.enum(['accepted', 'replayed']) };
const confirmedDraft = z.extend(reviewResultObject, {
  ...acknowledged,
  intent: z.literal('save-draft'),
  draftVersion: draftVersion.shape.version,
});
const confirmedSubmission = z.extend(reviewResultObject, {
  ...acknowledged,
  intent: z.literal('publish'),
  submission: operationId,
});
interface ConfirmedDraft extends Infer<typeof confirmedDraft> {}
interface ConfirmedSubmission extends Infer<typeof confirmedSubmission> {}
interface Processed extends Infer<typeof processed> {}
interface Expired extends Infer<typeof expired> {}
type Settled = Processed | Expired;
export type ConfirmResult = ConfirmedDraft | ConfirmedSubmission | Settled;
export const confirmResult: z.ZodMiniType<ConfirmResult> = z.union([
  confirmedDraft,
  confirmedSubmission,
  processed,
  expired,
]);
const confirmationResultObject = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('accepted'),
    submission: operationId,
    reviewId: z.string(),
  }),
  z.object({ status: z.literal('unknown') }),
  z.object({ status: z.literal(OPERATION_EXPIRED) }),
]);
export const confirmationResult: z.ZodMiniType<
  Infer<typeof confirmationResultObject>
> = confirmationResultObject;
const sendAcknowledged = z.extend(ownerSnapshotObject, {
  ...acknowledged,
  submission: operationId,
});
interface SendAcknowledged extends Infer<typeof sendAcknowledged> {}
export type SendResult = SendAcknowledged | Settled;
export const sendResult: z.ZodMiniType<SendResult> = z.union([
  sendAcknowledged,
  processed,
  expired,
]);
const replyAcknowledged = z.extend(ownerSnapshotObject, {
  ...acknowledged,
  review: reviewId,
  block: blockToken,
});
interface ReplyAcknowledged extends Infer<typeof replyAcknowledged> {}
export type ClarificationResult = ReplyAcknowledged | Settled;
export const clarificationResult: z.ZodMiniType<ClarificationResult> = z.union([
  replyAcknowledged,
  processed,
  expired,
]);

const ownerActivity = z.object({ agent: agentState });
const watchSnapshot = z.extend(ownerSnapshotObject, ownerActivity.shape);

const ownerBootstrap = z.object({
  origin: z.string(),
  page: z.string(),
  revision: z.string(),
  serverVersion: z.string(),
});
const joinBootstrap = z.object({ sourcePath: z.string() });
const watchMessage = z.discriminatedUnion('event', [
  z.extend(watchSnapshot, {
    event: z.literal('snapshot'),
    serverVersion: z.string(),
  }),
  z.object({ event: z.literal('heartbeat') }),
  z.object({ event: z.literal('revision'), revision: z.string() }),
]);

export type OwnerActivity = Infer<typeof ownerActivity>;
export type WatchSnapshot = Infer<typeof watchSnapshot>;

export type OwnerDraft = Infer<typeof ownerDraft>;
export type OwnerBootstrap = Infer<typeof ownerBootstrap>;
export type JoinBootstrap = Infer<typeof joinBootstrap>;
export type WatchMessage = Infer<typeof watchMessage>;
