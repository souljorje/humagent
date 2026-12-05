import { ACTIONS, LIMITS, mapRecord } from '@humagent/shared';
import {
  type AnySchema,
  asyncIteratorObject,
  type ErrorMap,
  type InferSchemaOutput,
  oc,
  type RouterContractClient,
  type Schema,
} from '@orpc/contract';
import * as z from 'zod/mini';

import {
  cleanResult,
  queryResult,
  rebindResult,
  releaseResult,
  reportState,
  reviewWriteResult,
  statusResult,
  stopResult,
  transferResult,
  type WaitEvent,
  waitEvent,
} from './agent';
import {
  type CapabilityError,
  type CapabilityErrors,
  capabilityErrors,
} from './errors';
import type { ReadonlyData } from './infer';
import {
  clarificationResult,
  confirmationResult,
  confirmResult,
  ownerSnapshot,
  reviewResult,
  sendResult,
} from './owner';
import {
  acceptance,
  blockToken,
  checkedJson,
  confirmIntent,
  count,
  draftVersion,
  identifier,
  operationId,
  reviewId,
  reviewState,
} from './primitives';
import { marker, reviewInput } from './review';

const nonempty = () => z.string().check(z.minLength(1));
const artifact = () => identifier.check(z.meta({ description: 'Artifact ID' }));
const claim = () => identifier.check(z.meta({ description: 'Agent claim ID' }));
const pageNumber = z.string().check(z.regex(/^\d{1,9}$/));
const network = z
  .optional(z.boolean())
  .check(z.meta({ description: 'Allow external resources in trusted HTML.' }));

function capability<
  S extends z.ZodMiniObject,
  O extends AnySchema,
  K extends CapabilityError = never,
  A extends boolean = true,
>(
  input: S,
  output: O,
  description: string,
  codes: readonly K[] = [],
  options?: { readonly artifact: A },
): {
  input: S;
  output: O;
  description: string;
  errors: CapabilityErrors<K, A>;
} {
  return {
    input,
    output,
    description,
    errors: capabilityErrors(codes, options),
  };
}

const { version, vendor, validate } = waitEvent['~standard'];
const waitEventSchema: Schema<WaitEvent, WaitEvent> = {
  '~standard': { version, vendor, validate },
};

const selectedReview = reviewId.check(
  z.meta({ title: 'id', description: 'Review ID' }),
);
const responseDescription = z.meta({
  description: 'Response text for the owner',
});
const responseText = nonempty().check(responseDescription);

const agent = {
  wait: capability(
    z.strictObject({
      source: nonempty().check(
        z.meta({
          description: 'HTML file, HTTP localhost app, or artifact ID',
        }),
      ),
      claim: z.optional(claim()),
      done: z.optional(nonempty()).check(
        z.meta({
          title: 'receipt',
          description: 'Complete this receipt before waiting.',
        }),
      ),
      network,
      openOnly: z.optional(z.boolean()).check(
        z.meta({
          description: 'Exit after opening the page or completing a receipt.',
        }),
      ),
    }),
    asyncIteratorObject(waitEventSchema),
    'Open an HTML file or localhost app, complete a receipt, and wait for feedback.',
    [
      'INVALID_PATH',
      'INTERRUPTED',
      'STALE_CLAIM',
      'STALE_RECEIPT',
      'CLAIM_CONFLICT',
      'LISTENER_ACTIVE',
    ],
  ),
  status: capability(
    z.strictObject({
      artifact: z.optional(artifact()),
    }),
    statusResult,
    'Show all artifacts or one artifact.',
  ),
  clean: capability(
    z.strictObject({ artifact: z.optional(artifact()) }),
    cleanResult,
    'Remove terminal reviews.',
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
        .optional(reviewState)
        .check(z.meta({ description: 'Filter by review state' })),
      limit: z.optional(pageNumber).check(
        z.meta({
          description: `Number of results to request, up to ${LIMITS.queryPage}`,
        }),
      ),
      cursor: z
        .optional(pageNumber)
        .check(z.meta({ description: 'Next cursor from the previous result' })),
    }),
    queryResult,
    'Read a bounded page of accepted work.',
  ),
  report: capability(
    z.strictObject({
      artifact: artifact(),
      claim: claim(),
      receipt: z
        .optional(nonempty())
        .check(z.meta({ description: 'Current receipt ID' })),
      review: selectedReview,
      state: reportState.check(z.meta({ description: 'Decision to report' })),
      responseText: z.optional(responseText).check(responseDescription),
      action: z.optional(z.enum(ACTIONS)).check(
        z.meta({
          description: 'Who must act before blocked work can resume',
        }),
      ),
    }),
    reviewWriteResult,
    'Report a decision for one review.',
    [
      'REVIEW_NOT_FOUND',
      'STALE_CLAIM',
      'STALE_RECEIPT',
      'STALE_ACTION',
      'FINAL_CONFLICT',
    ],
  ),
  respond: capability(
    z.strictObject({
      artifact: artifact(),
      claim: claim(),
      review: selectedReview,
      responseText,
    }),
    reviewWriteResult,
    'Append a text response to an acquired review.',
    ['REVIEW_NOT_FOUND', 'STALE_CLAIM', 'STALE_RECEIPT'],
  ),
  release: capability(
    z.strictObject({ artifact: artifact(), claim: claim() }),
    releaseResult,
    'Release an agent claim and return unfinished work to the queue.',
    ['STALE_CLAIM'],
  ),
  rebind: capability(
    z.strictObject({
      artifact: artifact(),
      source: nonempty().check(
        z.meta({ description: 'New HTML file or HTTP localhost app' }),
      ),
      network,
    }),
    rebindResult,
    'Bind an artifact to a new source.',
    ['INVALID_PATH'],
  ),
  transfer: capability(
    z.strictObject({
      artifact: artifact(),
      claim: claim(),
      to: identifier.check(
        z.meta({ description: 'Replacement claim ID from the conflict' }),
      ),
    }),
    transferResult,
    'Transfer unfinished work to a new agent claim.',
    ['STALE_CLAIM'],
  ),
  stop: capability(
    z.strictObject({}),
    stopResult,
    'Stop the server and retain saved artifacts.',
    [],
    { artifact: false },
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
    reviewResult,
    'Save a draft in the current session.',
    ['STALE_DRAFT', 'OPERATION_CONFLICT', 'LIMIT_REACHED'],
  ),
  confirm: capability(
    z.strictObject({
      operation: acceptance.shape.operation,
      intent: confirmIntent,
      previous: z.optional(draftVersion),
      review: reviewInput,
    }),
    confirmResult,
    'Save a draft or publish one interaction.',
    ['DRAFT_NOT_FOUND', 'STALE_DRAFT', 'OPERATION_CONFLICT', 'LIMIT_REACHED'],
  ),
  findConfirmation: capability(
    z.strictObject({ operation: operationId }),
    confirmationResult,
    'Read the acceptance reference for a Live Confirm.',
  ),
  removeDraft: capability(
    draftVersion,
    ownerSnapshot,
    'Remove a draft from the current session.',
    ['STALE_DRAFT'],
  ),
  setInstruction: capability(
    z.strictObject({ instruction: z.string(), instructionVersion: count }),
    ownerSnapshot,
    'Set the instruction for the next Send.',
    ['STALE_INSTRUCTION'],
  ),
  send: capability(
    acceptance,
    sendResult,
    'Accept the selected draft versions and applicable instruction.',
    [
      'STALE_DRAFT',
      'OPERATION_CONFLICT',
      'INVALID_SELECTION',
      'EMPTY_SEND',
      'LIMIT_REACHED',
    ],
  ),
  withdraw: capability(
    z.strictObject({ review: reviewId }),
    ownerSnapshot,
    'Withdraw a queued review before its first acquisition.',
    ['REVIEW_NOT_FOUND', 'NOT_WITHDRAWABLE'],
  ),
  reply: capability(
    z.strictObject({
      operation: operationId,
      review: reviewId,
      block: blockToken,
      text: nonempty(),
    }),
    clarificationResult,
    'Answer a human requested action and queue the same review.',
    ['REVIEW_NOT_FOUND', 'STALE_ACTION', 'OPERATION_CONFLICT'],
  ),
  clearCompleted: capability(
    z.strictObject({}),
    ownerSnapshot,
    'Clear Completed reviews from this artifact.',
  ),
  view: capability(
    z.strictObject({}),
    ownerSnapshot,
    'Read the current owner view.',
  ),
};

export const capabilities = { owner, agent };

type Entry = {
  readonly input: AnySchema;
  readonly output: AnySchema;
  readonly errors: ErrorMap;
};

function procedure<
  S extends AnySchema,
  O extends AnySchema,
  E extends ErrorMap,
>({
  input,
  output,
  errors,
}: {
  readonly input: S;
  readonly output: O;
  readonly errors: E;
}) {
  return oc.errors(errors).input(input).output(output);
}

type NamespaceContract<T extends Record<string, Entry>> = {
  [K in keyof T]: ReturnType<
    typeof procedure<T[K]['input'], T[K]['output'], T[K]['errors']>
  >;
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
    readonly errors: T[K]['errors'];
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
