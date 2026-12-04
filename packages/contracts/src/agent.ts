import { REPORT_STATES } from '@humagent/shared';
import * as z from 'zod/mini';

import type { Infer } from './infer';
import {
  agentState,
  artifactView,
  count,
  identifier,
  itemProjection,
  itemProjectionObject,
  itemSelector,
  progress,
  sentFeedback,
  source,
  sourceBinding,
} from './primitives';
import { review, reviewContent, reviewId } from './review';

export const reportState = z.enum(REPORT_STATES);

const waitArtifact = { artifact: z.string() };

const opened = z.object({
  ...waitArtifact,
  // Private join URL with the session key in its fragment.
  url: z.string(),
  viewing: z.boolean(),
  attempt: z.optional(z.string()),
  source,
  note: z.string(),
});

export const attemptConflict = z.strictObject({
  artifact: identifier,
  attempt: identifier,
  unfinishedReceipts: z.boolean(),
  waiting: z.boolean(),
  replacement: identifier,
});
export type AttemptConflict = Infer<typeof attemptConflict>;

export const errorBody = z.object({ error: z.string(), message: z.string() });

const submittedReview = z.safeExtend(review, {
  draftVersion: reviewId.draftVersion,
});
const deliveredReviewObject = z.safeExtend(
  submittedReview,
  itemProjectionObject.shape,
);
interface DeliveredReview extends Infer<typeof deliveredReviewObject> {}
const deliveredReview: z.ZodMiniType<DeliveredReview> = deliveredReviewObject;
const feedbackBatch = z.object({
  id: z.string(),
  revision: z.string(),
  source: sourceBinding,
  instruction: z.optional(z.string()),
  page: z.string(),
  instructionItem: z.optional(itemProjection),
  reviews: z.array(deliveredReview),
});

const openOnlyResult = z.extend(opened, { status: z.literal('opened') });

/** What a wait returns when the owner sends feedback. */
export const delivery = z.object({
  ...waitArtifact,
  status: z.literal('feedback'),
  source,
  receipt: z.string(),
  attempt: z.string(),
  feedback: z.readonly(z.array(feedbackBatch)),
});

export const waitResult = z.discriminatedUnion('status', [
  openOnlyResult,
  delivery,
  z.object({
    ...waitArtifact,
    status: z.enum(['interrupted', 'completed']),
  }),
]);

export const waitEvent = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('opened'),
    ...opened.shape,
  }),
  z.object({ event: z.literal('result'), result: waitResult }),
]);

export type OpenedArtifact = Infer<typeof opened>;
export type OpenOnlyResult = Infer<typeof openOnlyResult>;
export type Delivery = Infer<typeof delivery>;
export type WaitResult = Infer<typeof waitResult>;
export type DeliveredFeedback = Delivery['feedback'][number];

export type ErrorBody = Infer<typeof errorBody>;
export type WaitEvent = Infer<typeof waitEvent>;

const agentViewObject = z.extend(artifactView, {
  pending: z.array(
    z.object({
      id: reviewId.id,
      tool: reviewContent.shape.tool,
      summary: reviewContent.shape.summary,
      context: reviewContent.shape.context,
    }),
  ),
  sent: z.array(sentFeedback),
  agent: agentState,
  progress,
  attempt: z.optional(z.string()),
});
export interface AgentView extends Infer<typeof agentViewObject> {}
export const agentView: z.ZodMiniType<AgentView> = agentViewObject;

const artifactReadError = z.object({
  id: z.string(),
  path: z.string(),
  reason: z.string(),
});
const statusList = z.object({
  artifacts: z.array(agentView),
  errors: z.array(artifactReadError),
});
interface StatusList extends Infer<typeof statusList> {}
export type StatusResult = AgentView | StatusList;
export const statusResult: z.ZodMiniType<StatusResult> = z.union([
  agentView,
  statusList,
]);
const queryItemObject = z.extend(itemProjectionObject, {
  item: itemSelector,
  submission: z.string(),
  page: z.string(),
  revision: z.string(),
  source: sourceBinding,
  instruction: z.optional(z.string()),
  review: z.optional(submittedReview),
});
export interface QueryItem extends Infer<typeof queryItemObject> {}
const queryItem: z.ZodMiniType<QueryItem> = queryItemObject;
const queryResultObject = z.object({
  items: z.array(queryItem),
  next: z.optional(z.string()),
});
export interface QueryResult extends Infer<typeof queryResultObject> {}
export const queryResult: z.ZodMiniType<QueryResult> = queryResultObject;
const cleanResultObject = z.object({ removed: count });
export const cleanResult: z.ZodMiniType<Infer<typeof cleanResultObject>> =
  cleanResultObject;
const stopResultObject = z.object({ stopped: z.literal(true) });
export const stopResult: z.ZodMiniType<Infer<typeof stopResultObject>> =
  stopResultObject;

export type ArtifactReadError = Infer<typeof artifactReadError>;
