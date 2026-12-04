import { hasValidChangeTargets } from '@humagent/shared';
import * as z from 'zod/mini';

import type { Infer } from './infer';
import {
  checkedJson,
  draftVersion,
  jsonValue,
  sourceBinding,
} from './primitives';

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

function boundContent(input: ReturnType<typeof reviewFields>) {
  return z.extend(input, {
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
export const reviewContent = boundContent(reviewInput).check(
  z.refine(hasValidChangeTargets),
);
export const reviewId = {
  id: draftVersion.shape.id,
  draftVersion: draftVersion.shape.version,
};
export const review = z
  .extend(boundContent(reviewFields(jsonValue)), {
    id: reviewId.id,
  })
  .check(z.refine(hasValidChangeTargets));
export const reviewEnvelope = {
  ...reviewId,
  marker: z.optional(marker),
};
export const draftOnly = {
  key: z.optional(z.string()),
  local: z.optional(checkedJson),
};

export type Target = Infer<typeof target>;
export type Context = Infer<typeof reviewContext>;
export type ChangeInput = Infer<typeof reviewInput.shape.changes.def.element>;
export type Change = Infer<typeof review.shape.changes.def.element>;
export type Summary = Infer<typeof reviewInput.shape.summary>;
export type ReviewInput = Infer<typeof reviewInput>;
export type ReviewContent = Infer<typeof reviewContent>;
export type Review = Infer<typeof review>;

export type MarkerPosition = Infer<typeof marker>;
export type { Json, ObjectValue } from '@humagent/shared';
