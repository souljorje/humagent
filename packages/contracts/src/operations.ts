/** The inputs and results for each RPC operation. */
import * as z from 'zod/mini';

import {
  acceptance,
  draftPatch,
  jsonValue,
  marker,
  outcomeState,
  reviewInput,
} from './schemas';
import {
  OUTCOME_LABELS,
  type OutcomeState,
  type QueryResult,
} from './values/index';
import type { AgentView, OwnerSnapshot, StatusResult, WaitEvent } from './wire';

interface CliOptions<Field extends string = string> {
  readonly positional?: { readonly field: Field };
  readonly flags?: readonly {
    readonly field: Field;
    readonly name: string;
  }[];
}

export interface Operation {
  readonly description: string;
  readonly input: z.ZodMiniObject;
  readonly cli?: CliOptions;
  /** Carries the output type for the client and handler table. */
  readonly output: unknown;
}

const output = <T>() => undefined as T;
const nonempty = () => z.string().check(z.minLength(1));
const identifier = () => z.string().check(z.regex(/^[\w-]{1,200}$/));
const artifact = () =>
  identifier().check(z.meta({ description: 'Artifact ID' }));
const attempt = () =>
  identifier().check(z.meta({ description: 'Processing attempt ID' }));
const attemptFlag = { name: 'attempt', field: 'attempt' } as const;
const artifactPosition = { field: 'session' } as const;
const pageNumber = () => z.string().check(z.regex(/^\d{1,9}$/));

function defineOperations<const T extends Record<string, Operation>>(
  entries: T & {
    [K in keyof T]: {
      readonly cli?: CliOptions<Extract<keyof T[K]['input']['shape'], string>>;
    };
  },
): T {
  return entries;
}

export const operations = defineOperations({
  wait: {
    description:
      'Open an HTML file or localhost app, complete a receipt, and wait for feedback.',
    input: z.strictObject({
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
    cli: {
      positional: { field: 'source' },
      flags: [
        attemptFlag,
        { name: 'done', field: 'done' },
        { name: 'network', field: 'network' },
        { name: 'no-wait', field: 'openOnly' },
      ],
    },
    output: output<WaitEvent>(),
  },
  status: {
    description: 'Show all artifacts or one artifact.',
    input: z.strictObject({
      session: z.optional(artifact()),
    }),
    cli: { positional: { field: 'session' } },
    output: output<StatusResult>(),
  },
  end: {
    description: 'End an artifact and retain accepted work.',
    input: z.strictObject({
      session: artifact(),
      discard: z
        .optional(z.boolean())
        .check(
          z.meta({ description: 'Discard drafts and the draft instruction.' }),
        ),
    }),
    cli: {
      positional: { field: 'session' },
      flags: [{ name: 'discard', field: 'discard' }],
    },
    output: output<AgentView & { readonly ended: true }>(),
  },
  clean: {
    description: 'Remove reported work and empty ended artifacts.',
    input: z.strictObject({ session: z.optional(artifact()) }),
    cli: { positional: artifactPosition },
    output: output<{ readonly removed: number }>(),
  },
  rebind: {
    description: 'Bind an artifact to a new source.',
    input: z.strictObject({
      session: artifact(),
      source: nonempty().check(
        z.meta({ description: 'New HTML file or HTTP localhost app' }),
      ),
      network: z.optional(z.boolean()),
    }),
    cli: {
      positional: artifactPosition,
      flags: [
        { name: 'source', field: 'source' },
        { name: 'network', field: 'network' },
      ],
    },
    output: output<AgentView>(),
  },
  report: {
    description:
      'Report an outcome for one review or instruction in a receipt.',
    input: z.strictObject({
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
    cli: {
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
    output: output<AgentView>(),
  },
  transfer: {
    description: 'Transfer unfinished work to a new processing attempt.',
    input: z.strictObject({
      session: artifact(),
      attempt: attempt(),
      to: attempt(),
    }),
    cli: {
      positional: artifactPosition,
      flags: [
        { name: 'from', field: 'attempt' },
        { name: 'to', field: 'to' },
      ],
    },
    output: output<AgentView>(),
  },
  release: {
    description:
      'Release a processing attempt and return unfinished work to the queue.',
    input: z.strictObject({ session: artifact(), attempt: attempt() }),
    cli: { positional: artifactPosition, flags: [attemptFlag] },
    output: output<AgentView>(),
  },
  query: {
    description: 'Read a bounded page of accepted work.',
    input: z.strictObject({
      session: artifact(),
      submission: z.optional(identifier()),
      tool: z.optional(identifier()),
      state: z.optional(
        z.enum([...(Object.keys(OUTCOME_LABELS) as OutcomeState[]), 'pending']),
      ),
      limit: z.optional(pageNumber()),
      cursor: z.optional(pageNumber()),
    }),
    cli: {
      positional: artifactPosition,
      flags: [
        { name: 'submission', field: 'submission' },
        { name: 'tool', field: 'tool' },
        { name: 'state', field: 'state' },
        { name: 'limit', field: 'limit' },
        { name: 'cursor', field: 'cursor' },
      ],
    },
    output: output<QueryResult>(),
  },
  stop: {
    description: 'Stop the server and retain saved sessions.',
    input: z.strictObject({}),
    cli: {},
    output: output<{ readonly stopped: true }>(),
  },
  saveDraft: {
    description: 'Save a draft in the current session.',
    input: z.strictObject({
      review: reviewInput,
      key: z.optional(z.string()),
      marker: z.optional(marker),
      local: z.optional(jsonValue),
    }),
    output: output<OwnerSnapshot & { readonly reviewId: string }>(),
  },
  editDraft: {
    description: 'Edit a pending draft in the current session.',
    input: z.strictObject({
      id: nonempty(),
      draftVersion: z.int().check(z.gt(0)),
      patch: draftPatch,
    }),
    output: output<OwnerSnapshot>(),
  },
  removeDraft: {
    description: 'Remove a pending draft from the current session.',
    input: z.strictObject({ id: nonempty() }),
    output: output<OwnerSnapshot>(),
  },
  setInstruction: {
    description: 'Set the instruction for the next Send.',
    input: z.strictObject({ instruction: z.string() }),
    output: output<OwnerSnapshot>(),
  },
  send: {
    description:
      'Accept the selected draft versions and applicable instruction.',
    input: acceptance,
    output: output<OwnerSnapshot & { readonly submission: string }>(),
  },
  clearCompleted: {
    description: 'Clear Completed outcomes from this artifact.',
    input: z.strictObject({}),
    output: output<OwnerSnapshot>(),
  },
  view: {
    description: 'Read the current owner view.',
    input: z.strictObject({}),
    output: output<OwnerSnapshot>(),
  },
});

export type Name = keyof typeof operations;
export type Input<K extends Name> = z.input<(typeof operations)[K]['input']>;
export type Output<K extends Name> = (typeof operations)[K]['output'];

/** Check membership before using an operation name from a request. */
export function isOperation(name: string): name is Name {
  return Object.hasOwn(operations, name);
}
