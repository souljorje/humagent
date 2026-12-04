import {
  AGENT_STATES,
  isArtifactId,
  ITEM_STATES,
  type Json,
  LIMITS,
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
  .check(z.refine(isArtifactId, 'Invalid identifier'));

export const itemState = z.enum(ITEM_STATES);
export const operationId = z.uuidv7().check(z.toLowerCase());
export const count = z.int().check(z.nonnegative());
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
export const conversation = z.array(
  z.discriminatedUnion('kind', [response, clarification]),
);
export const requestedAction = z.strictObject({
  block: blockToken,
  humanRequired: z.boolean(),
});
export const at = z.int();

export const itemProjectionObject = z.object({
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
export const itemProjection: z.ZodMiniType<ItemProjection> =
  itemProjectionObject;

export const confirmIntent = z.enum(['save-draft', 'publish']);
export const draftVersion = z.strictObject({
  id: z.string(),
  version: z.int().check(z.positive()),
});
export const instructionVersion = z.int().check(z.nonnegative());
export const acceptance = z.strictObject({
  operation: operationId,
  page: z.string().check(z.minLength(1)),
  revision: z.string().check(z.minLength(1)),
  checked: z.readonly(z.array(draftVersion)),
  instructionVersion,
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
export const progress: z.ZodMiniType<Progress> = progressObject;

export const sentFeedback = z.object({
  id: z.string(),
  reviewIds: z.readonly(z.array(z.string())),
  revision: z.string(),
  progress,
});

export const agentState = z.enum(AGENT_STATES);

export type AgentState = Infer<typeof agentState>;
export type Source = Infer<typeof sourceBinding>;
export type Clarification = Infer<typeof clarification>;
