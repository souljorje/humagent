import * as z from 'zod/mini';
import type { Review, ReviewInput, Target } from '@/session';

export const jsonValue = z.json();

const coordinates = { x: z.number(), y: z.number() };
export const marker = z.strictObject(coordinates);

// Preserve opaque locator fields, including fields restored by legacy migration.
export const target: z.ZodMiniType<Target, Target> = z.catchall(
  z.object({
    id: z.optional(z.string()),
    selector: z.optional(z.string()),
    text: z.optional(z.string()),
    anchor: z.optional(
      z.catchall(
        z.object({
          start: z.optional(z.int().check(z.nonnegative())),
          end: z.optional(z.int().check(z.nonnegative())),
          quote: z.optional(z.string()),
          prefix: z.optional(z.string()),
          suffix: z.optional(z.string()),
        }),
        jsonValue,
      ),
    ),
    point: z.optional(z.catchall(z.object(coordinates), jsonValue)),
    found: z.optional(z.literal(false)),
  }),
  jsonValue,
);

const values = { value: jsonValue, oldValue: z.optional(jsonValue) };
const changeFields = {
  id: z.string(),
  type: z.string(),
  target: z.number(),
  ...values,
};
const changes = z.array(z.strictObject(changeFields));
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
        zoom: z.optional(z.number()),
      }),
    ),
    sourceHints: z.optional(jsonValue),
  }),
  data: z.optional(jsonValue),
};

export const reviewInput: z.ZodMiniType<ReviewInput, ReviewInput> =
  z.strictObject({
    ...reviewFields,
    changes,
  });

type DraftPatch = Partial<Pick<ReviewInput, 'changes' | 'summary' | 'data'>>;
export const draftPatch: z.ZodMiniType<DraftPatch, DraftPatch> = z.strictObject(
  {
    changes: z.optional(changes),
    summary: z.optional(reviewFields.summary),
    data: reviewFields.data,
  },
);

export const review: z.ZodMiniType<Review> = z.object({
  ...reviewFields,
  id: z.string(),
  changes: z.array(z.object({ ...changeFields, order: z.number() })),
});
