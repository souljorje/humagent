import { ensure } from '@humagent/shared';
import {
  type AnySchema,
  asyncIteratorObject,
  defineMeta,
  type InferContractRouterInputs,
  type InferContractRouterOutputs,
  oc,
  type RouterContractClient,
  type Schema,
  type as trustedOutput,
} from '@orpc/contract';
import * as z from 'zod/mini';

import { rpcErrors } from './errors';
import type { Infer, ReadonlyData } from './infer';
import {
  acceptance,
  agentView,
  checkedJson,
  cleanResult,
  draftVersion,
  endedView,
  feedbackMode,
  identifier,
  marker,
  outcomeState,
  ownerSnapshot,
  queryResult,
  queryState,
  reviewInput,
  reviewReply,
  sendReply,
  statusResult,
  stopResult,
  type WaitEvent,
  waitEvent,
} from './schemas';

function reply<S extends z.ZodMiniType>(_schema: S) {
  // Application projections already have the contract's output shape.
  return trustedOutput<Infer<S>>((output) => output);
}

interface CliOptions<Field extends string> {
  readonly positional?: Field;
  readonly rename?: Readonly<Partial<Record<Field, string>>>;
}

interface CliMetadata {
  readonly positional?: string;
  readonly flags: readonly {
    readonly field: string;
    readonly name: string;
  }[];
}

function cliMetadata(
  shape: z.ZodMiniObject['shape'],
  { positional, rename = {} }: CliOptions<string>,
): CliMetadata {
  const flags = Object.keys(shape)
    .filter((field) => field !== positional)
    .map((field) => ({
      field,
      name:
        rename[field] ??
        field.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()),
    }));
  return { positional, flags };
}

const nonempty = () => z.string().check(z.minLength(1));
const artifact = () => identifier.check(z.meta({ description: 'Artifact ID' }));
const attempt = () =>
  identifier.check(z.meta({ description: 'Processing attempt ID' }));
const pageNumber = z.string().check(z.regex(/^\d{1,9}$/));
const networkFlag = z
  .optional(z.boolean())
  .check(z.meta({ description: 'Allow external resources in trusted HTML.' }));

interface CapabilityMetadata {
  readonly description: string;
  readonly cli?: CliMetadata;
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
  return oc
    .input(input as Schema<ReadonlyData<z.input<S>>, ReadonlyData<z.output<S>>>)
    .output(output)
    .meta(describe({ description, cli: cli && cliMetadata(input.shape, cli) }));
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
      done: z.optional(identifier).check(
        z.meta({
          title: 'receipt',
          description: 'Complete this receipt before waiting.',
        }),
      ),
      network: networkFlag,
      openOnly: z.optional(z.boolean()).check(
        z.meta({
          description: 'Exit after opening the page or completing a receipt.',
        }),
      ),
    }),
    asyncIteratorObject(waitEvent as Schema<WaitEvent, WaitEvent>),
    'Open an HTML file or localhost app, complete a receipt, and wait for feedback.',
    {
      positional: 'source',
      rename: { openOnly: 'no-wait' },
    },
  ),
  status: capability(
    z.strictObject({
      artifact: z.optional(artifact()),
    }),
    reply(statusResult),
    'Show all artifacts or one artifact.',
    { positional: 'artifact' },
  ),
  end: capability(
    z.strictObject({
      artifact: artifact(),
      discard: z
        .optional(z.boolean())
        .check(
          z.meta({ description: 'Discard drafts and the draft instruction.' }),
        ),
    }),
    reply(endedView),
    'End an artifact and retain accepted work.',
    { positional: 'artifact' },
  ),
  clean: capability(
    z.strictObject({ artifact: z.optional(artifact()) }),
    reply(cleanResult),
    'Remove reported work and empty ended artifacts.',
    { positional: 'artifact' },
  ),
  rebind: capability(
    z.strictObject({
      artifact: artifact(),
      source: nonempty().check(
        z.meta({ description: 'New HTML file or HTTP localhost app' }),
      ),
      network: networkFlag,
    }),
    reply(agentView),
    'Bind an artifact to a new source.',
    { positional: 'artifact' },
  ),
  report: capability(
    z.strictObject({
      artifact: artifact(),
      attempt: attempt(),
      receipt: identifier.check(z.meta({ description: 'Receipt ID' })),
      review: z
        .optional(identifier)
        .check(z.meta({ description: 'Review ID' })),
      instruction: z
        .optional(identifier)
        .check(
          z.meta({ description: 'Submission ID for an instruction outcome' }),
        ),
      state: outcomeState.check(z.meta({ description: 'Outcome to report' })),
      note: z
        .optional(z.string())
        .check(z.meta({ description: 'Note for the owner' })),
    }),
    reply(agentView),
    'Report an outcome for one review or instruction in a receipt.',
    { positional: 'artifact' },
  ),
  transfer: capability(
    z.strictObject({
      artifact: artifact(),
      attempt: attempt(),
      to: identifier.check(
        z.meta({ description: 'Replacement attempt ID from the conflict' }),
      ),
    }),
    reply(agentView),
    'Transfer unfinished work to a new processing attempt.',
    { positional: 'artifact', rename: { attempt: 'from' } },
  ),
  release: capability(
    z.strictObject({ artifact: artifact(), attempt: attempt() }),
    reply(agentView),
    'Release a processing attempt and return unfinished work to the queue.',
    { positional: 'artifact' },
  ),
  query: capability(
    z.strictObject({
      artifact: artifact(),
      submission: z
        .optional(identifier)
        .check(z.meta({ description: 'Filter by submission ID' })),
      tool: z
        .optional(identifier)
        .check(z.meta({ description: 'Filter by tool ID' })),
      state: z
        .optional(queryState)
        .check(z.meta({ description: 'Filter by outcome or pending work' })),
      limit: z
        .optional(pageNumber)
        .check(
          z.meta({ description: 'Number of results to request, up to 100' }),
        ),
      cursor: z
        .optional(pageNumber)
        .check(z.meta({ description: 'Next cursor from the previous result' })),
    }),
    reply(queryResult),
    'Read a bounded page of accepted work.',
    { positional: 'artifact' },
  ),
  stop: capability(
    z.strictObject({}),
    reply(stopResult),
    'Stop the server and retain saved artifacts.',
    {},
  ),
  saveDraft: capability(
    z.strictObject({
      review: reviewInput,
      key: z.optional(z.string()),
      marker: z.optional(marker),
      local: z.optional(checkedJson),
    }),
    reply(reviewReply),
    'Save a draft in the current session.',
  ),
  confirm: capability(
    z.strictObject({
      operation: acceptance.shape.operation,
      mode: feedbackMode,
      previous: z.optional(draftVersion),
      review: reviewInput,
    }),
    reply(reviewReply),
    'Confirm one interaction in the current feedback mode.',
  ),
  setMode: capability(
    z.strictObject({ mode: feedbackMode }),
    reply(ownerSnapshot),
    'Set the feedback mode for this artifact.',
  ),
  removeDraft: capability(
    z.strictObject({ id: nonempty() }),
    reply(ownerSnapshot),
    'Remove a pending draft from the current session.',
  ),
  setInstruction: capability(
    z.strictObject({ instruction: z.string() }),
    reply(ownerSnapshot),
    'Set the instruction for the next Send.',
  ),
  send: capability(
    acceptance,
    reply(sendReply),
    'Accept the selected draft versions and applicable instruction.',
  ),
  clearCompleted: capability(
    z.strictObject({}),
    reply(ownerSnapshot),
    'Clear Completed outcomes from this artifact.',
  ),
  view: capability(
    z.strictObject({}),
    reply(ownerSnapshot),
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

export function cliFlagName<K extends Name>(
  operation: K,
  field: Extract<keyof Input<K>, string>,
) {
  const flag = cliCapability(operation).cli?.flags.find(
    (item) => item.field === field,
  );
  ensure(flag, `Unknown CLI flag for ${operation}.${field}`, 'ERROR');
  return flag.name;
}
