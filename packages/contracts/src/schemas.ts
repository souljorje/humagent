import * as z from 'zod/mini';

import {
  type AcceptedReview,
  FEEDBACK_MODES,
  hasValidChangeTargets,
  OUTCOME_LABELS,
  type OutcomeState,
  type Review,
  type ReviewInput,
  type SavedReview,
} from './values/index';

export const sourceBinding = z.discriminatedUnion('kind', [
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
export const outcomeState = z.enum(
  Object.keys(OUTCOME_LABELS) as OutcomeState[],
);
export const outcome = z.strictObject({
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

export const jsonValue = z.json();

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

const values = { value: jsonValue, oldValue: z.optional(jsonValue) };
const changeFields = {
  id: z.string(),
  type: z.string(),
  target: z.int(),
  ...values,
};
const reviewFields = {
  tool: z.string(),
  targets: z.array(target),
  summary: z.strictObject({
    title: z.string(),
    items: z.array(z.strictObject({ label: z.string(), ...values })),
    comment: z.optional(z.string()),
  }),
  context: z.strictObject({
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
  }),
  data: z.optional(jsonValue),
  relatedTo: z.optional(z.string()),
};

const inputFields = z.strictObject({
  ...reviewFields,
  changes: z.array(z.strictObject(changeFields)),
});

export const reviewInput: z.ZodMiniType<ReviewInput, ReviewInput> = inputFields;

const savedContent = {
  ...reviewFields,
  id: z.string(),
  context: z.extend(reviewFields.context, { source: sourceBinding }),
  changes: z.array(z.strictObject({ ...changeFields, order: z.number() })),
};

export const review: z.ZodMiniType<Review> = z
  .strictObject(savedContent)
  .check(z.refine(hasValidChangeTargets));

const draftFields = {
  ...savedContent,
  draftVersion: z.int().check(z.positive()),
  confirmationId: z.optional(z.string()),
  key: z.optional(z.string()),
  marker: z.optional(marker),
  local: z.optional(jsonValue),
};

export const savedReview: z.ZodMiniType<SavedReview> = z
  .strictObject(draftFields)
  .check(z.refine(hasValidChangeTargets));
export const acceptedReview: z.ZodMiniType<AcceptedReview> = z
  .strictObject({ ...draftFields, outcome: z.optional(outcome) })
  .check(z.refine(hasValidChangeTargets));

export const identifier = z.string().check(z.regex(/^[\w-]{1,200}$/));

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

export const storedArtifact = z.readonly(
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

export type Artifact = z.infer<typeof storedArtifact>;
export type Submission = z.infer<typeof submission>;
export type Receipt = z.infer<typeof receipt>;
export type Membership = Receipt['items'][number];

const source = z.object({
  kind: z.enum(['file', 'url']),
  value: z.string(),
});
const waitArtifact = { artifact: z.string() };

export const opened = z.object({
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
  transferCommand: z.string(),
  waitCommand: z.string(),
});
export type AttemptConflict = Readonly<z.infer<typeof attemptConflict>>;

export const errorBody = z.object({ error: z.string(), message: z.string() });

const feedbackBatch = z.object({
  id: z.string(),
  revision: z.string(),
  source: sourceBinding,
  instruction: z.optional(z.string()),
  reportInstruction: z.boolean(),
  reviews: z.readonly(z.array(review)),
});

export const openOnlyResult = z.object({
  ...opened.shape,
  status: z.optional(z.never()),
});

/** What a wait returns when the owner sends feedback. */
export const delivery = z.object({
  ...waitArtifact,
  status: z.literal('feedback'),
  source,
  receipt: z.string(),
  attempt: z.string(),
  feedback: z.readonly(z.array(feedbackBatch)),
});

export const waitResult = z.union([
  delivery,
  z.object({
    ...waitArtifact,
    status: z.enum(['ended', 'interrupted']),
  }),
  z.object({ ...waitArtifact, status: z.literal('completed') }),
  openOnlyResult,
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

export type OpenedArtifact = Readonly<z.infer<typeof opened>>;
export type OpenOnlyResult = Readonly<z.infer<typeof openOnlyResult>>;
export type Delivery = Readonly<z.infer<typeof delivery>>;
export type WaitResult = Readonly<z.infer<typeof waitResult>>;
export type DeliveredFeedback = Delivery['feedback'][number];
