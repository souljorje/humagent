import {
  AGENT_STATES,
  isIdentifier,
  type Json,
  LIMITS,
  mapRecord,
  REVIEW_LABELS,
  REVIEW_STATES,
} from '@humagent/shared';
import * as z from 'zod/mini';

import type { Infer } from './infer';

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
export const identifier = z
  .string()
  .check(z.refine(isIdentifier, 'Invalid identifier'));

export const reviewState = z.enum(REVIEW_STATES);
export const operationId = z.uuidv7().check(z.toLowerCase());
export const at = z.int();
export const count = z.int().check(z.nonnegative());
export const reviewId = z
  .string()
  .check(z.minLength(1), z.maxLength(LIMITS.key));
const response = z.strictObject({
  kind: z.literal('response'),
  id: identifier,
  claim: z.string(),
  at,
  text: z.string(),
});
export const blockToken = identifier;
const clarification = z.strictObject({
  kind: z.literal('clarification'),
  block: blockToken,
  at,
  text: z.string(),
});
export const conversation = z.array(
  z.discriminatedUnion('kind', [response, clarification]),
);
export const requestedAction = z.strictObject({
  block: blockToken,
  humanRequired: z.boolean(),
});

export type ReviewState = Infer<typeof reviewState>;

export const confirmIntent = z.enum(['save-draft', 'publish']);
export const draftVersion = z.strictObject({
  id: z.string(),
  version: z.int().check(z.positive()),
});
export const acceptance = z.strictObject({
  operation: operationId,
  page: z.string().check(z.minLength(1)),
  revision: z.string().check(z.minLength(1)),
  checked: z.readonly(z.array(draftVersion)),
  instructionVersion: count,
});

export const jsonValue: z.ZodMiniType<Json, Json> = z.json();
// The RPC decoder and artifact reader check the complete JSON value first.
export const checkedJson: typeof jsonValue = z.custom<Json>(
  (value) => value !== undefined,
);

export const source = z.object({
  kind: z.enum(['file', 'url']),
  value: z.string(),
});

export const artifactView = z.object({
  id: identifier,
  title: z.string(),
  createdAt: z.number(),
  instruction: z.string(),
  source,
});
export const progress = z.object({
  total: count,
  ...mapRecord<
    typeof REVIEW_LABELS,
    Record<keyof typeof REVIEW_LABELS, typeof count>
  >(REVIEW_LABELS, () => count),
  needsAttention: count,
  waiting: count,
});

export const submissionSummary = z.object({
  id: z.string(),
  reviewIds: z.readonly(z.array(reviewId)),
  revision: z.string(),
  progress,
});

export const agentState = z.enum(AGENT_STATES);

export type AgentState = Infer<typeof agentState>;
export type Source = Infer<typeof sourceBinding>;
export type Clarification = Infer<typeof clarification>;
