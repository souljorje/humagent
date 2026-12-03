import {
  type AnySchema,
  asyncIteratorObject,
  defineMeta,
  type InferContractRouterInputs,
  type InferContractRouterOutputs,
  oc,
  type RouterContractClient,
  type as trustedOutput,
} from '@orpc/contract';
import * as z from 'zod/mini';

import { rpcErrors } from './errors';
import {
  acceptance,
  draftVersion,
  feedbackMode,
  jsonValue,
  marker,
  outcomeState,
  reviewInput,
  waitEvent,
} from './schemas';
import {
  type AgentView,
  OUTCOME_LABELS,
  type OutcomeState,
  type OwnerSnapshot,
  type QueryResult,
  type StatusResult,
} from './values/index';

interface CliOptions<Field extends string = string> {
  readonly positional?: { readonly field: Field };
  readonly flags?: readonly {
    readonly field: Field;
    readonly name: string;
  }[];
}

const nonempty = () => z.string().check(z.minLength(1));
const identifier = () => z.string().check(z.regex(/^[\w-]{1,200}$/));
const artifact = () =>
  identifier().check(z.meta({ description: 'Artifact ID' }));
const attempt = () =>
  identifier().check(z.meta({ description: 'Processing attempt ID' }));
const attemptFlag = { name: 'attempt', field: 'attempt' } as const;
const artifactPosition = { field: 'session' } as const;
const pageNumber = () => z.string().check(z.regex(/^\d{1,9}$/));

interface CapabilityMetadata {
  readonly description: string;
  readonly cli?: CliOptions;
}

const [describe, getDescription] = defineMeta(
  'humagent',
  (metadata: CapabilityMetadata) => metadata,
);

function capability<S extends z.ZodMiniObject, O extends AnySchema>(
  input: S,
  output: O,
  description: string,
  cli?: CliOptions<Extract<keyof S['shape'], string>>,
) {
  return oc.input(input).output(output).meta(describe({ description, cli }));
}

export const contract = oc.errors(rpcErrors).router({
  wait: capability(
    z.strictObject({
      source: nonempty().check(
        z.meta({
          description: 'HTML file, HTTP localhost app, or artifact ID',
        }),
      ),
      attempt: z.optional(attempt()),
      done: z.optional(nonempty()).check(
        z.meta({
          title: 'receipt',
          description: 'Complete this receipt before waiting.',
        }),
      ),
      network: z
        .optional(z.boolean())
        .check(
          z.meta({ description: 'Allow external resources in trusted HTML.' }),
        ),
      openOnly: z.optional(z.boolean()).check(
        z.meta({
          description: 'Exit after opening the page or completing a receipt.',
        }),
      ),
    }),
    asyncIteratorObject(waitEvent),
    'Open an HTML file or localhost app, complete a receipt, and wait for feedback.',
    {
      positional: { field: 'source' },
      flags: [
        attemptFlag,
        { name: 'done', field: 'done' },
        { name: 'network', field: 'network' },
        { name: 'no-wait', field: 'openOnly' },
      ],
    },
  ),
  status: capability(
    z.strictObject({
      session: z.optional(artifact()),
    }),
    trustedOutput<StatusResult>(),
    'Show all artifacts or one artifact.',
    { positional: { field: 'session' } },
  ),
  end: capability(
    z.strictObject({
      session: artifact(),
      discard: z
        .optional(z.boolean())
        .check(
          z.meta({ description: 'Discard drafts and the draft instruction.' }),
        ),
    }),
    trustedOutput<AgentView & { readonly ended: true }>(),
    'End an artifact and retain accepted work.',
    {
      positional: { field: 'session' },
      flags: [{ name: 'discard', field: 'discard' }],
    },
  ),
  clean: capability(
    z.strictObject({ session: z.optional(artifact()) }),
    trustedOutput<{ readonly removed: number }>(),
    'Remove reported work and empty ended artifacts.',
    { positional: artifactPosition },
  ),
  rebind: capability(
    z.strictObject({
      session: artifact(),
      source: nonempty().check(
        z.meta({ description: 'New HTML file or HTTP localhost app' }),
      ),
      network: z.optional(z.boolean()),
    }),
    trustedOutput<AgentView>(),
    'Bind an artifact to a new source.',
    {
      positional: artifactPosition,
      flags: [
        { name: 'source', field: 'source' },
        { name: 'network', field: 'network' },
      ],
    },
  ),
  report: capability(
    z.strictObject({
      session: artifact(),
      attempt: attempt(),
      receipt: identifier(),
      review: z.optional(identifier()),
      instruction: z
        .optional(identifier())
        .check(
          z.meta({ description: 'Submission ID for an instruction outcome' }),
        ),
      state: outcomeState,
      note: z.optional(z.string()),
    }),
    trustedOutput<AgentView>(),
    'Report an outcome for one review or instruction in a receipt.',
    {
      positional: artifactPosition,
      flags: [
        attemptFlag,
        { name: 'receipt', field: 'receipt' },
        { name: 'review', field: 'review' },
        { name: 'instruction', field: 'instruction' },
        { name: 'state', field: 'state' },
        { name: 'note', field: 'note' },
      ],
    },
  ),
  transfer: capability(
    z.strictObject({
      session: artifact(),
      attempt: attempt(),
      to: attempt(),
    }),
    trustedOutput<AgentView>(),
    'Transfer unfinished work to a new processing attempt.',
    {
      positional: artifactPosition,
      flags: [
        { name: 'from', field: 'attempt' },
        { name: 'to', field: 'to' },
      ],
    },
  ),
  release: capability(
    z.strictObject({ session: artifact(), attempt: attempt() }),
    trustedOutput<AgentView>(),
    'Release a processing attempt and return unfinished work to the queue.',
    { positional: artifactPosition, flags: [attemptFlag] },
  ),
  query: capability(
    z.strictObject({
      session: artifact(),
      submission: z.optional(identifier()),
      tool: z.optional(identifier()),
      state: z.optional(
        z.enum([...(Object.keys(OUTCOME_LABELS) as OutcomeState[]), 'pending']),
      ),
      limit: z.optional(pageNumber()),
      cursor: z.optional(pageNumber()),
    }),
    trustedOutput<QueryResult>(),
    'Read a bounded page of accepted work.',
    {
      positional: artifactPosition,
      flags: [
        { name: 'submission', field: 'submission' },
        { name: 'tool', field: 'tool' },
        { name: 'state', field: 'state' },
        { name: 'limit', field: 'limit' },
        { name: 'cursor', field: 'cursor' },
      ],
    },
  ),
  stop: capability(
    z.strictObject({}),
    trustedOutput<{ readonly stopped: true }>(),
    'Stop the server and retain saved sessions.',
    {},
  ),
  saveDraft: capability(
    z.strictObject({
      review: reviewInput,
      key: z.optional(z.string()),
      marker: z.optional(marker),
      local: z.optional(jsonValue),
    }),
    trustedOutput<OwnerSnapshot & { readonly reviewId: string }>(),
    'Save a draft in the current session.',
  ),
  confirm: capability(
    z.strictObject({
      operation: acceptance.shape.operation,
      mode: feedbackMode,
      previous: z.optional(draftVersion),
      review: reviewInput,
    }),
    trustedOutput<OwnerSnapshot & { readonly reviewId: string }>(),
    'Confirm one interaction in the current feedback mode.',
  ),
  setMode: capability(
    z.strictObject({ mode: feedbackMode }),
    trustedOutput<OwnerSnapshot>(),
    'Set the feedback mode for this artifact.',
  ),
  removeDraft: capability(
    z.strictObject({ id: nonempty() }),
    trustedOutput<OwnerSnapshot>(),
    'Remove a pending draft from the current session.',
  ),
  setInstruction: capability(
    z.strictObject({ instruction: z.string() }),
    trustedOutput<OwnerSnapshot>(),
    'Set the instruction for the next Send.',
  ),
  send: capability(
    acceptance,
    trustedOutput<OwnerSnapshot & { readonly submission: string }>(),
    'Accept the selected draft versions and applicable instruction.',
  ),
  clearCompleted: capability(
    z.strictObject({}),
    trustedOutput<OwnerSnapshot>(),
    'Clear Completed outcomes from this artifact.',
  ),
  view: capability(
    z.strictObject({}),
    trustedOutput<OwnerSnapshot>(),
    'Read the current owner view.',
  ),
});

export type Name = keyof typeof contract;
export type Input<K extends Name> = InferContractRouterInputs<
  typeof contract
>[K];
export type Output<K extends Name> = InferContractRouterOutputs<
  typeof contract
>[K];
export type RpcClient = RouterContractClient<typeof contract>;

export function cliCapability<K extends Name>(name: K) {
  const procedure = contract[name];
  return {
    ...getDescription(procedure)!,
    input: procedure['~orpc'].inputSchemas![0] as z.ZodMiniType<Input<K>>,
  };
}
