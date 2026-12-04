import {
  ALREADY_PROCESSED,
  OPERATION_EXPIRED,
} from '@humagent/shared/operation-id';
import * as z from 'zod/mini';

import type { Infer } from './infer';
import {
  agentState,
  artifactView,
  blockToken,
  count,
  draftVersion,
  itemProjectionObject,
  itemSelector,
  operationId,
  progress,
  sentFeedback,
  sourceBinding,
} from './primitives';
import { draftOnly, reviewContent, reviewEnvelope } from './review';

const ownerReview = z.safeExtend(reviewContent, reviewEnvelope);
const ownerDraft = z.safeExtend(ownerReview, draftOnly);

const instructionResultObject = z.extend(itemProjectionObject, {
  submission: z.string(),
  instruction: z.optional(z.string()),
  page: z.string(),
  revision: z.string(),
  source: sourceBinding,
});
interface InstructionResult extends Infer<typeof instructionResultObject> {}
const instructionResult: z.ZodMiniType<InstructionResult> =
  instructionResultObject;
const sentReviewObject = z.safeExtend(ownerReview, {
  ...itemProjectionObject.shape,
  submission: z.string(),
  instruction: z.optional(z.string()),
});
export interface SentReview extends Infer<typeof sentReviewObject> {}
const sentReview: z.ZodMiniType<SentReview> = sentReviewObject;

const ownerViewObject = z.extend(artifactView, {
  instructionVersion: count,
  progress,
  submissions: z.array(sentFeedback),
  instructions: z.array(instructionResult),
  pending: z.array(ownerDraft),
  sent: z.array(sentReview),
});
export interface OwnerView extends Infer<typeof ownerViewObject> {}
const ownerView: z.ZodMiniType<OwnerView> = ownerViewObject;
const ownerSnapshotObject = z.object({ version: count, artifact: ownerView });
export interface OwnerSnapshot extends Infer<typeof ownerSnapshotObject> {}
export const ownerSnapshot: z.ZodMiniType<OwnerSnapshot> = ownerSnapshotObject;

const reviewReplyObject = z.extend(ownerSnapshotObject, {
  reviewId: z.string(),
});
export interface ReviewReply extends Infer<typeof reviewReplyObject> {}
export const reviewReply: z.ZodMiniType<ReviewReply> = reviewReplyObject;
const processed = z.extend(ownerSnapshotObject, {
  status: z.literal(ALREADY_PROCESSED),
});
const expired = z.extend(ownerSnapshotObject, {
  status: z.literal(OPERATION_EXPIRED),
});
const acknowledged = { status: z.enum(['accepted', 'replayed']) };
const confirmedDraft = z.extend(reviewReplyObject, {
  ...acknowledged,
  intent: z.literal('save-draft'),
  draftVersion: draftVersion.shape.version,
});
const confirmedSubmission = z.extend(reviewReplyObject, {
  ...acknowledged,
  intent: z.literal('publish'),
  submission: operationId,
});
interface ConfirmedDraft extends Infer<typeof confirmedDraft> {}
interface ConfirmedSubmission extends Infer<typeof confirmedSubmission> {}
interface Processed extends Infer<typeof processed> {}
interface Expired extends Infer<typeof expired> {}
type Settled = Processed | Expired;
export type ConfirmReply = ConfirmedDraft | ConfirmedSubmission | Settled;
export const confirmReply: z.ZodMiniType<ConfirmReply> = z.union([
  confirmedDraft,
  confirmedSubmission,
  processed,
  expired,
]);
export const confirmationLookup = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('accepted'),
    submission: operationId,
    reviewId: z.string(),
  }),
  z.object({ status: z.literal('unknown') }),
  z.object({ status: z.literal(OPERATION_EXPIRED) }),
]);
const sendAcknowledged = z.extend(ownerSnapshotObject, {
  ...acknowledged,
  submission: operationId,
});
interface SendAcknowledged extends Infer<typeof sendAcknowledged> {}
export type SendReply = SendAcknowledged | Settled;
export const sendReply: z.ZodMiniType<SendReply> = z.union([
  sendAcknowledged,
  processed,
  expired,
]);
const replyAcknowledged = z.extend(ownerSnapshotObject, {
  ...acknowledged,
  item: itemSelector,
  block: blockToken,
});
interface ReplyAcknowledged extends Infer<typeof replyAcknowledged> {}
export type ClarificationReply = ReplyAcknowledged | Settled;
export const clarificationReply: z.ZodMiniType<ClarificationReply> = z.union([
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
