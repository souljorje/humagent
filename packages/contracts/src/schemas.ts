import {
  AGENT_STATES,
  ALREADY_PROCESSED,
  FEEDBACK_MODES,
  hasValidChangeTargets,
  isArtifactId,
  ITEM_STATES,
  type Json,
  LIMITS,
  OPERATION_EXPIRED,
  REPORT_STATES,
} from '@humagent/shared';
import * as z from 'zod/mini';

import type { Infer } from './infer';

const sourceBinding = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('file'),
    value: z.string(),
    network: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('url'),
    value: z.string(),
    network: z.literal(true),
    host: z.string(),
  }),
]);
export const identifier = z
  .string()
  .check(z.refine(isArtifactId, 'Invalid identifier'));

export const itemState = z.enum(ITEM_STATES);
export const reportState = z.enum(REPORT_STATES);
export const operationId = z.uuidv7().check(z.toLowerCase());
const count = z.int().check(z.nonnegative());
export const itemSelector = z.strictObject({
  kind: z.enum(['review', 'instruction']),
  id: z.string().check(z.minLength(1), z.maxLength(LIMITS.key)),
});
const response = z.strictObject({
  kind: z.literal('response'),
  id: identifier,
  attempt: z.string(),
  at: z.int(),
  text: z.string(),
});
export const blockToken = identifier;
const clarification = z.strictObject({
  kind: z.literal('clarification'),
  block: blockToken,
  at: z.int(),
  text: z.string(),
});
const conversation = z.array(
  z.discriminatedUnion('kind', [response, clarification]),
);
const requestedAction = z.strictObject({
  block: blockToken,
  humanRequired: z.boolean(),
});
const at = z.int();
const decision = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('blocked'), at, ...requestedAction.shape }),
  z.strictObject({
    state: z.literal('completed'),
    at,
    expiresAt: at,
  }),
  z.strictObject({
    state: z.literal('failed'),
    at,
  }),
  z.strictObject({ state: z.literal('withdrawn'), at }),
]);
const lifecycle = z.strictObject({
  acquiredBy: z.optional(identifier),
  conversation,
  decision: z.optional(decision),
});
const itemProjectionObject = z.object({
  state: itemState,
  conversation,
  decidedAt: z.optional(at),
  expiresAt: z.optional(at),
  withdrawable: z.boolean(),
  requestedAction: z.optional(requestedAction),
});
export type ItemSelector = Infer<typeof itemSelector>;
export type ItemState = Infer<typeof itemState>;
export interface ItemProjection extends Infer<typeof itemProjectionObject> {}
const itemProjection: z.ZodMiniType<ItemProjection> = itemProjectionObject;
export type ItemLifecycle = Infer<typeof lifecycle>;
export type Clarification = Infer<typeof clarification>;

export const feedbackMode = z.enum(FEEDBACK_MODES);
export const draftVersion = z.strictObject({
  id: z.string(),
  version: z.int().check(z.positive()),
});
export const acceptance = z.strictObject({
  operation: operationId,
  page: z.string().check(z.minLength(1)),
  revision: z.string().check(z.minLength(1)),
  checked: z.readonly(z.array(draftVersion)),
  instructionVersion: z.int().check(z.nonnegative()),
});

const jsonValue: z.ZodMiniType<Json, Json> = z.json();
// The RPC decoder and artifact reader check the complete JSON value first.
export const checkedJson: typeof jsonValue = z.custom<Json>(
  (value) => value !== undefined,
);

export const marker = z.strictObject({ x: z.number(), y: z.number() });

const target = z.strictObject({
  id: z.optional(z.string()),
  selector: z.optional(z.string()),
  text: z.optional(z.string()),
  anchor: z.optional(
    z.strictObject({
      start: z.optional(z.int().check(z.nonnegative())),
      end: z.optional(z.int().check(z.nonnegative())),
      quote: z.string(),
      prefix: z.optional(z.string()),
      suffix: z.optional(z.string()),
    }),
  ),
  point: z.optional(marker),
});

const context = z.strictObject({
  page: z.string(),
  revision: z.string(),
  title: z.optional(z.string()),
  viewport: z.optional(
    z.strictObject({
      width: z.number(),
      height: z.number(),
      pixelRatio: z.optional(z.number()),
    }),
  ),
});
const boundContext = z.extend(context, { source: sourceBinding });
const reviewContext = z.partial(boundContext, { source: true });

function reviewFields(json: typeof jsonValue) {
  const values = { value: json, oldValue: z.optional(json) };
  const summary = z.strictObject({
    title: z.string(),
    items: z.array(z.strictObject({ label: z.string(), ...values })),
    comment: z.optional(z.string()),
  });
  const change = z.strictObject({
    // Stable within a review, even when two changes use the same type and target.
    id: z.string(),
    type: z.string(),
    target: z.int(),
    ...values,
  });
  return z.strictObject({
    tool: z.string(),
    targets: z.array(target),
    summary,
    context,
    data: z.optional(json),
    relatedTo: z.optional(z.string()),
    changes: z.array(change),
  });
}

function boundReview(input: ReturnType<typeof reviewFields>) {
  return z.extend(input, {
    id: z.string(),
    context: boundContext,
    changes: z.array(
      z.extend(input.shape.changes.def.element, {
        // Application order across reviews in a receipt.
        order: z.number(),
      }),
    ),
  });
}

export const reviewInput = reviewFields(checkedJson);
const reviewContent = boundReview(reviewInput);
export const review = boundReview(reviewFields(jsonValue)).check(
  z.refine(hasValidChangeTargets),
);
const draftContent = z.extend(reviewContent, {
  draftVersion: z.int().check(z.positive()),
  key: z.optional(z.string()),
  marker: z.optional(marker),
  local: z.optional(checkedJson),
});
const savedReview = draftContent.check(z.refine(hasValidChangeTargets));
const acceptedContent = z.extend(draftContent, {
  lifecycle,
});
const acceptedReview = acceptedContent.check(z.refine(hasValidChangeTargets));

export type Source = Infer<typeof sourceBinding>;
export type Target = Infer<typeof target>;
export type Context = Infer<typeof reviewContext>;
export type ChangeInput = Infer<typeof reviewInput.shape.changes.def.element>;
export type Change = Infer<typeof review.shape.changes.def.element>;
export type Summary = Infer<typeof reviewInput.shape.summary>;
export type ReviewInput = Infer<typeof reviewInput>;
export type Review = Infer<typeof review>;
export type SavedReview = Infer<typeof savedReview>;
export type AcceptedReview = Infer<typeof acceptedReview>;
export type MarkerPosition = Infer<typeof marker>;
export type { Json, ObjectValue } from '@humagent/shared';

const ids = z.readonly(z.array(z.string()));
const submission = z.readonly(
  z.strictObject({
    id: acceptance.shape.operation,
    revision: acceptance.shape.revision,
    page: acceptance.shape.page,
    intent: z.union([
      z.omit(acceptance, { operation: true, revision: true, page: true }),
      z.strictObject({
        kind: z.literal('live'),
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
const membership = z.extend(itemSelector, { round: count });
const receipt = z.strictObject({
  id: z.string(),
  items: z
    .array(membership)
    .check(z.minLength(1), z.maxLength(LIMITS.feedbackPerReceipt)),
});

const processingAttempt = z.readonly(
  z.strictObject({
    id: identifier,
    receipts: z.readonly(z.array(receipt)),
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
    mode: feedbackMode,
    version: count,
    lastWriteAt: z.int(),
    drafts: z.readonly(z.array(savedReview)),
    instruction: z.string(),
    instructionVersion: count,
    submissions: z.readonly(z.array(submission)),
    operations: z.readonly(z.array(operationRecord)),
    attempt: z.optional(processingAttempt),
    attemptGeneration: count,
    changeOrder: count,
  }),
);

export const ARTIFACT_FORMAT = 13;
export const artifactFile = z.object({
  format: z.literal(ARTIFACT_FORMAT),
  artifact: storedArtifact,
});

export type OperationRecord = Infer<typeof operationRecord>;
export type ArtifactFile = Infer<typeof artifactFile>;
export type Artifact = Infer<typeof storedArtifact>;
export type Submission = Infer<typeof submission>;
export type Receipt = Infer<typeof receipt>;
export type Membership = Receipt['items'][number];

const source = z.object({
  kind: z.enum(['file', 'url']),
  value: z.string(),
});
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
  draftVersion: draftContent.shape.draftVersion,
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

const artifactView = z.object({
  id: identifier,
  title: z.string(),
  createdAt: z.number(),
  instruction: z.string(),
  source,
});
const progressObject = z.object({
  total: count,
  queued: count,
  processing: count,
  blocked: count,
  completed: count,
  failed: count,
  withdrawn: count,
  needsAttention: count,
  waiting: count,
});
export interface Progress extends Infer<typeof progressObject> {}
const progress: z.ZodMiniType<Progress> = progressObject;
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
const sentReviewObject = z.extend(
  z.omit(draftContent, { local: true, key: true }),
  {
    ...itemProjectionObject.shape,
    submission: z.string(),
    instruction: z.optional(z.string()),
  },
);
export interface SentReview extends Infer<typeof sentReviewObject> {}
const sentReview: z.ZodMiniType<SentReview> = sentReviewObject;
const sentFeedback = z.object({
  id: z.string(),
  reviewIds: ids,
  revision: z.string(),
  progress,
});
const ownerViewObject = z.extend(artifactView, {
  mode: feedbackMode,
  instructionVersion: count,
  progress,
  submissions: z.array(sentFeedback),
  instructions: z.array(instructionResult),
  pending: z.array(savedReview),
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
  mode: z.literal('collect'),
  draftVersion: draftVersion.shape.version,
});
const confirmedSubmission = z.extend(reviewReplyObject, {
  ...acknowledged,
  mode: z.literal('live'),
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

const agentState = z.enum(AGENT_STATES);
const agentViewObject = z.extend(artifactView, {
  pending: z.array(
    z.pick(reviewContent, {
      id: true,
      tool: true,
      summary: true,
      context: true,
    }),
  ),
  sent: z.array(sentFeedback),
  agent: agentState,
  progress,
  attempt: z.optional(z.string()),
});
export interface AgentView extends Infer<typeof agentViewObject> {}
export const agentView: z.ZodMiniType<AgentView> = agentViewObject;
const ownerActivity = z.object({ agent: agentState });
const liveSnapshot = z.extend(ownerSnapshotObject, ownerActivity.shape);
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

const ownerBootstrap = z.object({
  origin: z.string(),
  page: z.string(),
  revision: z.string(),
  serverVersion: z.string(),
});
const joinBootstrap = z.object({ sourcePath: z.string() });
const liveMessage = z.discriminatedUnion('event', [
  z.extend(liveSnapshot, {
    event: z.literal('snapshot'),
    serverVersion: z.string(),
  }),
  z.object({ event: z.literal('heartbeat') }),
  z.object({ event: z.literal('revision'), revision: z.string() }),
]);

export type AgentState = Infer<typeof agentState>;
export type OwnerActivity = Infer<typeof ownerActivity>;
export type LiveSnapshot = Infer<typeof liveSnapshot>;
export type ArtifactReadError = Infer<typeof artifactReadError>;
export type OwnerBootstrap = Infer<typeof ownerBootstrap>;
export type JoinBootstrap = Infer<typeof joinBootstrap>;
export type LiveMessage = Infer<typeof liveMessage>;
