import {
  ALREADY_PROCESSED,
  OPERATION_EXPIRED,
} from '@humagent/shared/operation-id';
import * as z from 'zod/mini';

import type { Infer } from './infer';
import { projectedInstruction, projectedReview } from './item';
import {
  agentState,
  artifactView,
  blockToken,
  count,
  draftVersion,
  itemId,
  operationId,
  progress,
  submissionSummary,
} from './primitives';
import { draftOnly, marker, reviewContent, reviewEnvelope } from './review';

const ownerReview = z.safeExtend(reviewContent, reviewEnvelope);
const ownerDraft = z.safeExtend(ownerReview, draftOnly);

const ownerItem = z.discriminatedUnion('kind', [
  z.strictObject({
    ...projectedReview.shape,
    marker: z.optional(marker),
    withdrawable: z.boolean(),
  }),
  z.strictObject({
    ...projectedInstruction.shape,
    withdrawable: z.boolean(),
  }),
]);
export type OwnerItem = Infer<typeof ownerItem>;
export type OwnerReviewItem = Extract<OwnerItem, { kind: 'review' }>;

const ownerViewObject = z.extend(artifactView, {
  instructionVersion: count,
  progress,
  submissions: z.array(submissionSummary),
  items: z.array(ownerItem),
  pending: z.array(ownerDraft),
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
const confirmationLookupObject = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('accepted'),
    submission: operationId,
    reviewId: z.string(),
  }),
  z.object({ status: z.literal('unknown') }),
  z.object({ status: z.literal(OPERATION_EXPIRED) }),
]);
export const confirmationLookup: z.ZodMiniType<
  Infer<typeof confirmationLookupObject>
> = confirmationLookupObject;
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
  item: itemId,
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
