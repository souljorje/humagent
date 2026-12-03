import * as z from 'zod/mini';

import {
  DRAFT_EDIT_FIELDS,
  type DraftPatch,
  hasValidChangeTargets,
  OUTCOME_LABELS,
  type OutcomeState,
  type Review,
  type ReviewInput,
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
export const acceptance = z.strictObject({
  operation: z.string().check(z.minLength(1)),
  revision: z.string().check(z.minLength(1)),
  checked: z.readonly(
    z.array(
      z.strictObject({
        id: z.string(),
        version: z.int().check(z.positive()),
      }),
    ),
  ),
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
    source: z.optional(sourceBinding),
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

export const reviewInput: z.ZodMiniType<ReviewInput, ReviewInput> =
  inputFields.check(z.refine(hasValidChangeTargets));

export const draftPatch: z.ZodMiniType<DraftPatch, DraftPatch> = z.partial(
  z.pick(inputFields, DRAFT_EDIT_FIELDS),
);

const savedContent = {
  ...reviewFields,
  id: z.string(),
  changes: z.array(z.strictObject({ ...changeFields, order: z.number() })),
};

export const review: z.ZodMiniType<Review> = z
  .strictObject(savedContent)
  .check(z.refine(hasValidChangeTargets));

const draftFields = {
  ...savedContent,
  draftVersion: z.int().check(z.positive()),
  key: z.optional(z.string()),
  marker: z.optional(marker),
  local: z.optional(jsonValue),
};

export const savedReview = z
  .strictObject(draftFields)
  .check(z.refine(hasValidChangeTargets));
export const acceptedReview = z
  .strictObject({ ...draftFields, outcome: z.optional(outcome) })
  .check(z.refine(hasValidChangeTargets));

const source = z.object({
  kind: z.enum(['file', 'url']),
  value: z.string(),
});
const waitSession = { session: z.string() };

export const opened = z.object({
  ...waitSession,
  // Private join URL with the session key in its fragment.
  url: z.string(),
  viewing: z.boolean(),
  attempt: z.optional(z.string()),
  source,
  note: z.string(),
});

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
  ...waitSession,
  status: z.literal('feedback'),
  source,
  receipt: z.string(),
  attempt: z.string(),
  feedback: z.readonly(z.array(feedbackBatch)),
});

export const waitResult = z.union([
  delivery,
  z.object({
    ...waitSession,
    status: z.enum(['ended', 'interrupted']),
  }),
  z.object({ ...waitSession, status: z.literal('completed') }),
  openOnlyResult,
]);

export const waitFrame = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('opened'),
    ...opened.shape,
    // A wait can recover unfinished feedback from an ended session.
    ended: z.optional(z.literal(true)),
  }),
  z.object({ event: z.literal('result'), result: waitResult }),
  z.object({ event: z.literal('error'), ...errorBody.shape }),
]);

export type OpenedSession = Readonly<z.infer<typeof opened>>;
export type OpenOnlyResult = Readonly<z.infer<typeof openOnlyResult>>;
export type Delivery = Readonly<z.infer<typeof delivery>>;
export type WaitResult = Readonly<z.infer<typeof waitResult>>;
export type DeliveredFeedback = Delivery['feedback'][number];
