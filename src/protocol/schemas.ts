import * as z from 'zod/mini';
import type { Review, ReviewInput, Target } from '@/session';

export const jsonValue = z.json();

const coordinates = { x: z.number(), y: z.number() };
export const marker = z.strictObject(coordinates);

const anchorFields = {
  start: z.optional(z.int().check(z.nonnegative())),
  end: z.optional(z.int().check(z.nonnegative())),
  quote: z.optional(z.string()),
  prefix: z.optional(z.string()),
  suffix: z.optional(z.string()),
};
const locatorFields = {
  id: z.optional(z.string()),
  selector: z.optional(z.string()),
  text: z.optional(z.string()),
  found: z.optional(z.literal(false)),
};
const targetInput = z.strictObject({
  ...locatorFields,
  anchor: z.optional(z.strictObject({ ...anchorFields, quote: z.string() })),
  point: z.optional(marker),
});

// Preserve opaque locator fields, including fields restored by legacy migration.
const target: z.ZodMiniType<Target> = z.pipe(
  z.catchall(
    z.object({
      ...locatorFields,
      anchor: z.optional(z.catchall(z.object(anchorFields), jsonValue)),
      point: z.optional(z.catchall(z.object(coordinates), jsonValue)),
    }),
    jsonValue,
  ),
  z.transform((target) => {
    const { elementKey: _, uniqueText: __, ...locator } = target;
    return locator;
  }),
);

const values = { value: jsonValue, oldValue: z.optional(jsonValue) };
const changeFields = {
  id: z.string(),
  type: z.string(),
  target: z.number(),
  ...values,
};
const changes = z.array(z.strictObject({ ...changeFields, target: z.int() }));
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
    targets: z.array(targetInput),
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
