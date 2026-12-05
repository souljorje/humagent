import { REPORT_STATES } from '@humagent/shared';
import * as z from 'zod/mini';

import { projectedReview, submissionFields } from './accepted-review';
import type { Infer } from './infer';
import {
  agentState,
  artifactView,
  count,
  identifier,
  progress,
  reviewId,
  source,
  submissionSummary,
} from './primitives';

export const reportState = z.enum(REPORT_STATES);

const waitArtifact = { artifact: z.string() };

const opened = z.object({
  ...waitArtifact,
  // Private join URL with the session key in its fragment.
  url: z.string(),
  viewing: z.boolean(),
  claim: z.optional(z.string()),
  source,
  note: z.string(),
});

export const agentClaimConflict = z.strictObject({
  artifact: identifier,
  claim: identifier,
  unfinishedReceipts: z.boolean(),
  listening: z.boolean(),
  replacement: identifier,
});
export type AgentClaimConflict = Infer<typeof agentClaimConflict>;

const submissionContextObject = z.strictObject(submissionFields);
export interface AgentReview extends Infer<typeof projectedReview> {}
export interface SubmissionContext extends Infer<
  typeof submissionContextObject
> {}
const agentReview: z.ZodMiniType<AgentReview> = projectedReview;
const submissionContext: z.ZodMiniType<SubmissionContext> =
  submissionContextObject;

const agentPage = {
  reviews: z.array(agentReview),
  submissions: z.array(submissionContext),
};

const openOnlyResult = z.extend(opened, { status: z.literal('opened') });

/** What a wait returns when the owner sends feedback. */
export const delivery = z.object({
  ...waitArtifact,
  status: z.literal('feedback'),
  source,
  receipt: z.string(),
  claim: z.string(),
  ...agentPage,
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

export type WaitEvent = Infer<typeof waitEvent>;

const agentViewObject = z.extend(artifactView, {
  submissions: z.array(submissionSummary),
  agent: agentState,
  progress,
  claim: z.optional(z.string()),
});
export interface AgentView extends Infer<typeof agentViewObject> {}
export const agentView: z.ZodMiniType<AgentView> = agentViewObject;

const reviewWriteResultObject = z.strictObject({
  review: reviewId,
  state: projectedReview.shape.state,
  progress,
});
export interface ReviewWriteResult extends Infer<
  typeof reviewWriteResultObject
> {}
export const reviewWriteResult: z.ZodMiniType<ReviewWriteResult> =
  reviewWriteResultObject;
const releaseResultObject = z.strictObject({ claim: z.null(), progress });
export interface ReleaseResult extends Infer<typeof releaseResultObject> {}
export const releaseResult: z.ZodMiniType<ReleaseResult> = releaseResultObject;
const transferResultObject = z.strictObject({ claim: identifier, progress });
export interface TransferResult extends Infer<typeof transferResultObject> {}
export const transferResult: z.ZodMiniType<TransferResult> =
  transferResultObject;
const rebindResultObject = z.strictObject({ source, progress });
export interface RebindResult extends Infer<typeof rebindResultObject> {}
export const rebindResult: z.ZodMiniType<RebindResult> = rebindResultObject;

const artifactReadError = z.object({
  id: z.string(),
  path: z.string(),
  reason: z.string(),
});
const statusResultObject = z.object({
  artifacts: z.array(agentView),
  errors: z.array(artifactReadError),
});
export interface StatusResult extends Infer<typeof statusResultObject> {}
export const statusResult: z.ZodMiniType<StatusResult> = statusResultObject;
const queryResultObject = z.object({
  ...agentPage,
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
