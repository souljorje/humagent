import {
  AGENT_STATES,
  FEEDBACK_MODES,
  hasValidChangeTargets,
  isArtifactId,
  type Json,
  OUTCOME_LABELS,
} from '@humagent/shared';
import * as z from 'zod/mini';

import type { Infer } from './infer';

const outcomeStates = Object.keys(
  OUTCOME_LABELS,
) as (keyof typeof OUTCOME_LABELS)[];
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
export const outcomeState = z.enum(outcomeStates);
const outcome = z.strictObject({
  state: outcomeState,
  note: z.optional(z.string()),
});
export const feedbackMode = z.enum(FEEDBACK_MODES);
export const draftVersion = z.strictObject({
  id: z.string(),
  version: z.int().check(z.positive()),
});
export const acceptance = z.strictObject({
  operation: z.string().check(z.minLength(1)),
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
  confirmationId: z.optional(z.string()),
  key: z.optional(z.string()),
  marker: z.optional(marker),
  local: z.optional(checkedJson),
});
const savedReview = draftContent.check(z.refine(hasValidChangeTargets));
const acceptedContent = z.extend(draftContent, {
  outcome: z.optional(outcome),
});
const acceptedReview = acceptedContent.check(z.refine(hasValidChangeTargets));

export const identifier = z
  .string()
  .check(z.refine(isArtifactId, 'Invalid identifier'));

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
export type Outcome = Infer<typeof outcome>;
export type OutcomeState = Infer<typeof outcomeState>;
export type FeedbackMode = Infer<typeof feedbackMode>;
export type MarkerPosition = Infer<typeof marker>;
export type { Json, ObjectValue } from '@humagent/shared';

const ids = z.readonly(z.array(z.string()));
const count = z.int().check(z.gte(0));
const submission = z.readonly(
  z.strictObject({
    id: acceptance.shape.operation,
    revision: acceptance.shape.revision,
    intent: z.union([
      z.omit(acceptance, { operation: true, revision: true }),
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
        outcome: z.optional(outcome),
        cleared: z.optional(z.literal(true)),
      }),
    ),
  }),
);
const receipt = z.readonly(
  z.strictObject({
    id: z.string(),
    items: z.readonly(
      z.array(
        z.readonly(
          z.strictObject({
            submission: z.string(),
            reviews: ids,
            instruction: z.boolean(),
          }),
        ),
      ),
    ),
  }),
);

const processingAttempt = z.readonly(
  z.strictObject({
    id: identifier,
    receipts: z.readonly(z.array(receipt)),
  }),
);

const storedArtifact = z.readonly(
  z.strictObject({
    id: identifier,
    title: z.string(),
    source: sourceBinding,
    sessionKey: z.string().check(z.regex(/^[\w-]+$/)),
    createdAt: z.int(),
    ended: z.boolean(),
    mode: feedbackMode,
    version: count,
    lastWriteAt: z.int(),
    drafts: z.readonly(z.array(savedReview)),
    instruction: z.string(),
    instructionVersion: count,
    submissions: z.readonly(z.array(submission)),
    attempt: z.optional(processingAttempt),
    attemptGeneration: count,
    changeOrder: count,
  }),
);

export const ARTIFACT_FORMAT = 10;
export const artifactFile = z.object({
  format: z.literal(ARTIFACT_FORMAT),
  artifact: storedArtifact,
});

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

const feedbackBatch = z.object({
  id: z.string(),
  revision: z.string(),
  source: sourceBinding,
  instruction: z.optional(z.string()),
  reportInstruction: z.boolean(),
  reviews: z.readonly(z.array(review)),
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
    status: z.enum(['ended', 'interrupted', 'completed']),
  }),
]);

export const waitEvent = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('opened'),
    ...opened.shape,
    // A wait can recover unfinished feedback from an ended artifact.
    ended: z.optional(z.literal(true)),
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
  ended: z.boolean(),
  instruction: z.string(),
  source,
});
const progress = z.object({ total: count, reported: count });
const instructionResult = z.object({
  submission: z.string(),
  instruction: z.string(),
  outcome: z.optional(outcome),
});
const sentReview = z.extend(
  z.omit(acceptedContent, { local: true, confirmationId: true, key: true }),
  { submission: z.string() },
);
const ownerView = z.extend(artifactView, {
  mode: feedbackMode,
  instructionVersion: count,
  progress,
  instructions: z.array(instructionResult),
  pending: z.array(savedReview),
  sent: z.array(sentReview),
});
export const ownerSnapshot = z.object({ version: count, artifact: ownerView });
export const reviewReply = z.extend(ownerSnapshot, { reviewId: z.string() });
export const sendReply = z.extend(ownerSnapshot, { submission: z.string() });

const sentFeedback = z.object({
  id: z.string(),
  reviewIds: ids,
  revision: z.string(),
  status: z.enum(['queued', 'delivered', 'reported']),
  progress,
});
const agentState = z.enum(AGENT_STATES);
export const agentView = z.extend(artifactView, {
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
  attempt: z.optional(z.string()),
});
export const endedView = z.extend(agentView, { ended: z.literal(true) });
const ownerActivity = z.object({ agent: agentState });
const liveSnapshot = z.extend(ownerSnapshot, ownerActivity.shape);
const artifactReadError = z.object({
  id: z.string(),
  path: z.string(),
  reason: z.string(),
});
export const statusResult = z.union([
  agentView,
  z.object({
    artifacts: z.array(agentView),
    errors: z.array(artifactReadError),
  }),
]);
const queryItem = z.object({
  submission: z.string(),
  revision: z.string(),
  source: sourceBinding,
  instruction: z.optional(z.string()),
  instructionOutcome: z.optional(outcome),
  review: z.optional(review),
  outcome: z.optional(outcome),
});
export const queryResult = z.object({
  items: z.array(queryItem),
  next: z.optional(z.string()),
});
export const queryState = z.enum([...outcomeStates, 'pending']);
export const cleanResult = z.object({ removed: count });
export const stopResult = z.object({ stopped: z.literal(true) });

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

export type SentReview = Infer<typeof sentReview>;
export type OwnerSnapshot = Infer<typeof ownerSnapshot>;
export type OwnerView = Infer<typeof ownerView>;
export type AgentState = Infer<typeof agentState>;
export type AgentView = Infer<typeof agentView>;
export type OwnerActivity = Infer<typeof ownerActivity>;
export type LiveSnapshot = Infer<typeof liveSnapshot>;
export type ArtifactReadError = Infer<typeof artifactReadError>;
export type StatusResult = Infer<typeof statusResult>;
export type QueryItem = Infer<typeof queryItem>;
export type QueryResult = Infer<typeof queryResult>;
export type OwnerBootstrap = Infer<typeof ownerBootstrap>;
export type JoinBootstrap = Infer<typeof joinBootstrap>;
export type LiveMessage = Infer<typeof liveMessage>;
