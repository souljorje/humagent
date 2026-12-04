import { ACTIONS, ensure, mapRecord } from '@humagent/shared';
import {
  type AnySchema,
  asyncIteratorObject,
  type InferSchemaOutput,
  oc,
  type RouterContractClient,
  type Schema,
  type as trustedOutput,
} from '@orpc/contract';
import * as z from 'zod/mini';

import {
  agentView,
  cleanResult,
  queryResult,
  reportState,
  statusResult,
  stopResult,
  type WaitEvent,
  waitEvent,
} from './agent';
import { rpcErrors } from './errors';
import type { ReadonlyData } from './infer';
import {
  type ClarificationReply,
  clarificationReply,
  confirmationLookup,
  type ConfirmReply,
  confirmReply,
  ownerSnapshot,
  type ReviewReply,
  reviewReply,
  type SendReply,
  sendReply,
} from './owner';
import {
  acceptance,
  blockToken,
  checkedJson,
  confirmIntent,
  draftVersion,
  identifier,
  instructionVersion,
  itemSelector,
  itemState,
  operationId,
} from './primitives';
import { marker, reviewInput } from './review';

function reply<T>(_schema: z.ZodMiniType<T>) {
  // Application projections already have the contract's output shape.
  return trustedOutput<T>((output) => output);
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

function capability<S extends z.ZodMiniObject, O extends AnySchema>(
  input: S,
  output: O,
  description: string,
  cli?: CliOptions<Extract<keyof S['shape'], string>>,
) {
  return {
    input,
    output,
    description,
    cli: cli && cliMetadata(input.shape, cli),
  };
}

const { version, vendor, validate } = waitEvent['~standard'];
const waitEventSchema: Schema<WaitEvent, WaitEvent> = {
  '~standard': { version, vendor, validate },
};

const agentItem = {
  review: z
    .optional(itemSelector.shape.id)
    .check(z.meta({ description: 'Review ID' })),
  instruction: z
    .optional(itemSelector.shape.id)
    .check(z.meta({ description: 'Submission ID for an instruction' })),
};
const responseText = nonempty().check(
  z.meta({ description: 'Response text for the owner' }),
);

const agent = {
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
      network: networkFlag,
      openOnly: z.optional(z.boolean()).check(
        z.meta({
          description: 'Exit after opening the page or completing a receipt.',
        }),
      ),
    }),
    asyncIteratorObject(waitEventSchema),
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
  clean: capability(
    z.strictObject({ artifact: z.optional(artifact()) }),
    reply(cleanResult),
    'Remove terminal items.',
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
        .optional(itemState)
        .check(z.meta({ description: 'Filter by item state' })),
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
  report: capability(
    z.strictObject({
      artifact: artifact(),
      attempt: attempt(),
      receipt: z
        .optional(nonempty())
        .check(z.meta({ description: 'Current receipt ID' })),
      ...agentItem,
      state: reportState.check(z.meta({ description: 'Decision to report' })),
      responseText: z
        .optional(responseText)
        .check(z.meta({ description: 'Response text for the owner' })),
      action: z.optional(z.enum(ACTIONS)).check(
        z.meta({
          description: 'Who must act before blocked work can resume',
        }),
      ),
    }),
    reply(agentView),
    'Report a decision for one item.',
    { positional: 'artifact' },
  ),
  respond: capability(
    z.strictObject({
      artifact: artifact(),
      attempt: attempt(),
      ...agentItem,
      responseText,
    }),
    reply(agentView),
    'Append a text response to an acquired item.',
    { positional: 'artifact' },
  ),
  release: capability(
    z.strictObject({ artifact: artifact(), attempt: attempt() }),
    reply(agentView),
    'Release a processing attempt and return unfinished work to the queue.',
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
  stop: capability(
    z.strictObject({}),
    reply(stopResult),
    'Stop the server and retain saved artifacts.',
    {},
  ),
};

const owner = {
  saveDraft: capability(
    z.strictObject({
      review: reviewInput,
      key: z.optional(z.string()),
      previous: z.optional(draftVersion),
      marker: z.optional(marker),
      local: z.optional(checkedJson),
    }),
    reply<ReviewReply>(reviewReply),
    'Save a draft in the current session.',
  ),
  confirm: capability(
    z.strictObject({
      operation: acceptance.shape.operation,
      intent: confirmIntent,
      previous: z.optional(draftVersion),
      review: reviewInput,
    }),
    reply<ConfirmReply>(confirmReply),
    'Save a draft or publish one interaction.',
  ),
  lookupConfirmation: capability(
    z.strictObject({ operation: operationId }),
    reply(confirmationLookup),
    'Read the acceptance reference for a Live Confirm.',
  ),
  removeDraft: capability(
    draftVersion,
    reply(ownerSnapshot),
    'Remove a pending draft from the current session.',
  ),
  setInstruction: capability(
    z.strictObject({ instruction: z.string(), instructionVersion }),
    reply(ownerSnapshot),
    'Set the instruction for the next Send.',
  ),
  send: capability(
    acceptance,
    reply<SendReply>(sendReply),
    'Accept the selected draft versions and applicable instruction.',
  ),
  withdraw: capability(
    z.strictObject({ item: itemSelector }),
    reply(ownerSnapshot),
    'Withdraw a queued item before its first acquisition.',
  ),
  reply: capability(
    z.strictObject({
      operation: operationId,
      item: itemSelector,
      block: blockToken,
      text: nonempty(),
    }),
    reply<ClarificationReply>(clarificationReply),
    'Answer a human requested action and queue the same item.',
  ),
  clearCompleted: capability(
    z.strictObject({}),
    reply(ownerSnapshot),
    'Clear Completed items from this artifact.',
  ),
  view: capability(
    z.strictObject({}),
    reply(ownerSnapshot),
    'Read the current owner view.',
  ),
};

const capabilities = { owner, agent };

type Entry = { readonly input: AnySchema; readonly output: AnySchema };
const builder = oc.errors(rpcErrors);

function procedure<S extends AnySchema, O extends AnySchema>({
  input,
  output,
}: {
  readonly input: S;
  readonly output: O;
}) {
  return builder.input(input).output(output);
}

type NamespaceContract<T extends Record<string, Entry>> = {
  [K in keyof T]: ReturnType<typeof procedure<T[K]['input'], T[K]['output']>>;
};

function buildNamespace<T extends Record<string, Entry>>(entries: T) {
  return mapRecord<T, NamespaceContract<T>>(entries, (_, entry) =>
    procedure(entry),
  );
}

type Table = typeof capabilities;
type ReadonlySchemas<T extends Record<string, Entry>> = {
  [K in keyof T]: {
    readonly input: Schema<
      ReadonlyData<z.input<T[K]['input']>>,
      ReadonlyData<z.output<T[K]['input']>>
    >;
    readonly output: T[K]['output'];
  };
};
const schemas: { [N in keyof Table]: ReadonlySchemas<Table[N]> } = capabilities;

export const contract = oc.router({
  owner: buildNamespace(schemas.owner),
  agent: buildNamespace(schemas.agent),
});

type Input<E> = E extends { input: infer S extends z.ZodMiniType }
  ? ReadonlyData<z.output<S>>
  : never;
type Result<E> = E extends { output: infer S extends AnySchema }
  ? InferSchemaOutput<S>
  : never;

export type AgentName = keyof typeof agent;
export type OwnerName = keyof typeof owner;
export type AgentInput<K extends AgentName> = Input<(typeof agent)[K]>;
export type AgentResult<K extends AgentName> = Result<(typeof agent)[K]>;
export type OwnerInput<K extends OwnerName> = Input<(typeof owner)[K]>;
export type OwnerOutput<K extends OwnerName> = Result<(typeof owner)[K]>;
export type RpcClient = RouterContractClient<typeof contract>;

type CliEntries = {
  [K in AgentName]: Omit<(typeof agent)[K], 'input'> & {
    readonly input: z.ZodMiniType<AgentInput<K>>;
  };
};
export const cliEntries: CliEntries = capabilities.agent;

export function cliFlagName<K extends AgentName>(
  operation: K,
  field: Extract<keyof AgentInput<K>, string>,
) {
  const flag = cliEntries[operation].cli?.flags.find(
    (item) => item.field === field,
  );
  ensure(flag, `Unknown CLI flag for ${operation}.${field}`, 'ERROR');
  return flag.name;
}
