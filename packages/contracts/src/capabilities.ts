import { ACTIONS, mapRecord } from '@humagent/shared';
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
  agentView,
  cleanResult,
  queryResult,
  reportState,
  statusResult,
  stopResult,
  type WaitEvent,
  waitEvent,
} from './agent';
import { artifactErrors, requestErrors, rpcErrors } from './errors';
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
  draftVersion,
  identifier,
  instructionVersion,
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
  E extends ErrorMap,
>(input: S, output: O, description: string, errors: E) {
  return {
    input,
    output,
    description,
    errors,
  };
}

const { version, vendor, validate } = waitEvent['~standard'];
const waitEventSchema: Schema<WaitEvent, WaitEvent> = {
  '~standard': { version, vendor, validate },
};

const selectedReview = reviewId.check(
  z.meta({ title: 'id', description: 'Review ID' }),
);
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
    {
      ...requestErrors,
      ...artifactErrors,
      INVALID_PATH: rpcErrors.INVALID_PATH,
      INTERRUPTED: rpcErrors.INTERRUPTED,
      STALE_CLAIM: rpcErrors.STALE_CLAIM,
      STALE_RECEIPT: rpcErrors.STALE_RECEIPT,
      CLAIM_CONFLICT: rpcErrors.CLAIM_CONFLICT,
      LISTENER_ACTIVE: rpcErrors.LISTENER_ACTIVE,
    },
  ),
  status: capability(
    z.strictObject({
      artifact: z.optional(artifact()),
    }),
    statusResult,
    'Show all artifacts or one artifact.',
    { ...requestErrors, ...artifactErrors },
  ),
  clean: capability(
    z.strictObject({ artifact: z.optional(artifact()) }),
    cleanResult,
    'Remove terminal reviews.',
    { ...requestErrors, ...artifactErrors },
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
      limit: z
        .optional(pageNumber)
        .check(
          z.meta({ description: 'Number of results to request, up to 100' }),
        ),
      cursor: z
        .optional(pageNumber)
        .check(z.meta({ description: 'Next cursor from the previous result' })),
    }),
    queryResult,
    'Read a bounded page of accepted work.',
    { ...requestErrors, ...artifactErrors },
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
      responseText: z
        .optional(responseText)
        .check(z.meta({ description: 'Response text for the owner' })),
      action: z.optional(z.enum(ACTIONS)).check(
        z.meta({
          description: 'Who must act before blocked work can resume',
        }),
      ),
    }),
    agentView,
    'Report a decision for one review.',
    {
      ...requestErrors,
      ...artifactErrors,
      REVIEW_NOT_FOUND: rpcErrors.REVIEW_NOT_FOUND,
      STALE_CLAIM: rpcErrors.STALE_CLAIM,
      STALE_RECEIPT: rpcErrors.STALE_RECEIPT,
      STALE_ACTION: rpcErrors.STALE_ACTION,
      FINAL_CONFLICT: rpcErrors.FINAL_CONFLICT,
    },
  ),
  respond: capability(
    z.strictObject({
      artifact: artifact(),
      claim: claim(),
      review: selectedReview,
      responseText,
    }),
    agentView,
    'Append a text response to an acquired review.',
    {
      ...requestErrors,
      ...artifactErrors,
      REVIEW_NOT_FOUND: rpcErrors.REVIEW_NOT_FOUND,
      STALE_CLAIM: rpcErrors.STALE_CLAIM,
      STALE_RECEIPT: rpcErrors.STALE_RECEIPT,
    },
  ),
  release: capability(
    z.strictObject({ artifact: artifact(), claim: claim() }),
    agentView,
    'Release an agent claim and return unfinished work to the queue.',
    {
      ...requestErrors,
      ...artifactErrors,
      STALE_CLAIM: rpcErrors.STALE_CLAIM,
    },
  ),
  rebind: capability(
    z.strictObject({
      artifact: artifact(),
      source: nonempty().check(
        z.meta({ description: 'New HTML file or HTTP localhost app' }),
      ),
      network,
    }),
    agentView,
    'Bind an artifact to a new source.',
    {
      ...requestErrors,
      ...artifactErrors,
      INVALID_PATH: rpcErrors.INVALID_PATH,
    },
  ),
  transfer: capability(
    z.strictObject({
      artifact: artifact(),
      claim: claim(),
      to: identifier.check(
        z.meta({ description: 'Replacement claim ID from the conflict' }),
      ),
    }),
    agentView,
    'Transfer unfinished work to a new agent claim.',
    {
      ...requestErrors,
      ...artifactErrors,
      STALE_CLAIM: rpcErrors.STALE_CLAIM,
    },
  ),
  stop: capability(
    z.strictObject({}),
    stopResult,
    'Stop the server and retain saved artifacts.',
    { ...requestErrors },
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
    {
      ...requestErrors,
      ...artifactErrors,
      STALE_DRAFT: rpcErrors.STALE_DRAFT,
      OPERATION_CONFLICT: rpcErrors.OPERATION_CONFLICT,
      LIMIT_REACHED: rpcErrors.LIMIT_REACHED,
    },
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
    {
      ...requestErrors,
      ...artifactErrors,
      DRAFT_NOT_FOUND: rpcErrors.DRAFT_NOT_FOUND,
      STALE_DRAFT: rpcErrors.STALE_DRAFT,
      OPERATION_CONFLICT: rpcErrors.OPERATION_CONFLICT,
      LIMIT_REACHED: rpcErrors.LIMIT_REACHED,
    },
  ),
  findConfirmation: capability(
    z.strictObject({ operation: operationId }),
    confirmationResult,
    'Read the acceptance reference for a Live Confirm.',
    { ...requestErrors, ...artifactErrors },
  ),
  removeDraft: capability(
    draftVersion,
    ownerSnapshot,
    'Remove a pending draft from the current session.',
    {
      ...requestErrors,
      ...artifactErrors,
      STALE_DRAFT: rpcErrors.STALE_DRAFT,
    },
  ),
  setInstruction: capability(
    z.strictObject({ instruction: z.string(), instructionVersion }),
    ownerSnapshot,
    'Set the instruction for the next Send.',
    {
      ...requestErrors,
      ...artifactErrors,
      STALE_DRAFT: rpcErrors.STALE_DRAFT,
    },
  ),
  send: capability(
    acceptance,
    sendResult,
    'Accept the selected draft versions and applicable instruction.',
    {
      ...requestErrors,
      ...artifactErrors,
      STALE_DRAFT: rpcErrors.STALE_DRAFT,
      OPERATION_CONFLICT: rpcErrors.OPERATION_CONFLICT,
      INVALID_SELECTION: rpcErrors.INVALID_SELECTION,
      EMPTY_SEND: rpcErrors.EMPTY_SEND,
      LIMIT_REACHED: rpcErrors.LIMIT_REACHED,
    },
  ),
  withdraw: capability(
    z.strictObject({ review: reviewId }),
    ownerSnapshot,
    'Withdraw a queued review before its first acquisition.',
    {
      ...requestErrors,
      ...artifactErrors,
      REVIEW_NOT_FOUND: rpcErrors.REVIEW_NOT_FOUND,
      NOT_WITHDRAWABLE: rpcErrors.NOT_WITHDRAWABLE,
    },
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
    {
      ...requestErrors,
      ...artifactErrors,
      REVIEW_NOT_FOUND: rpcErrors.REVIEW_NOT_FOUND,
      STALE_ACTION: rpcErrors.STALE_ACTION,
      OPERATION_CONFLICT: rpcErrors.OPERATION_CONFLICT,
    },
  ),
  clearCompleted: capability(
    z.strictObject({}),
    ownerSnapshot,
    'Clear Completed reviews from this artifact.',
    { ...requestErrors, ...artifactErrors },
  ),
  view: capability(
    z.strictObject({}),
    ownerSnapshot,
    'Read the current owner view.',
    { ...requestErrors, ...artifactErrors },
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
