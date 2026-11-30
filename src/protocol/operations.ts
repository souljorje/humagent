/** The inputs, results, and allowed callers for each RPC operation. */
import * as z from 'zod/mini';
import type { Feedback, Role } from '@/session';
import { LIMITS } from '@/shared/limits';
import type {
  AgentView,
  OwnerSnapshot,
  StatusResult,
  WaitEvent,
} from './contracts';
import { draftPatch, jsonValue, marker, reviewInput } from './schemas';

export interface CliArgument {
  readonly field: string;
  readonly description: string;
  readonly value?: string;
}

export interface CliOptions {
  readonly positional?: CliArgument & { readonly required: boolean };
  readonly flags?: readonly (CliArgument & {
    readonly name: string;
    readonly type: 'string' | 'boolean';
  })[];
}

export interface Operation {
  readonly description: string;
  readonly input: z.ZodMiniObject;
  readonly roles: readonly Role[];
  readonly stream?: true;
  readonly cli?: CliOptions;
  /** Carries the output type for the client and handler table. */
  readonly output: unknown;
}

const output = <T>() => undefined as T;
const nonempty = () => z.string().check(z.minLength(1));
const sessionId = () => z.string().check(z.regex(/^[\w-]+$/));

const pageLookup = z.strictObject({
  page: nonempty(),
  revision: nonempty(),
  reviews: z.record(
    nonempty(),
    z.strictObject({
      draftVersion: z.int().check(z.gt(0)),
      revision: nonempty(),
      // Unlisted targets in a partial lookup have unknown results.
      partial: z.optional(z.literal(true)),
      unresolved: z.readonly(
        z
          .array(z.int().check(z.gte(0)))
          .check(
            z.refine((indexes) => new Set(indexes).size === indexes.length),
          ),
      ),
    }),
  ),
});

export const operations = {
  wait: {
    description: 'Open a source, complete a receipt, and wait for feedback.',
    input: z.strictObject({
      source: nonempty(),
      done: z.optional(nonempty()),
      network: z.optional(z.boolean()),
      openOnly: z.optional(z.boolean()),
    }),
    roles: ['agent'],
    stream: true,
    cli: {
      positional: { field: 'source', required: true, description: 'HTML file' },
      flags: [
        {
          name: 'done',
          field: 'done',
          type: 'string',
          value: 'receipt',
          description: 'Complete this receipt before waiting.',
        },
        {
          name: 'network',
          field: 'network',
          type: 'boolean',
          description: 'Allow external resources in trusted HTML.',
        },
        {
          name: 'no-wait',
          field: 'openOnly',
          type: 'boolean',
          description: 'Exit after opening the page or completing a receipt.',
        },
      ],
    },
    output: output<WaitEvent>(),
  },
  status: {
    description: 'Show all sessions or one session.',
    input: z.strictObject({ session: z.optional(sessionId()) }),
    roles: ['agent'],
    cli: {
      positional: {
        field: 'session',
        required: false,
        description: 'Session ID',
      },
    },
    output: output<StatusResult>(),
  },
  end: {
    description: 'End a session and retain unfinished feedback.',
    input: z.strictObject({
      session: sessionId(),
      discard: z.optional(z.boolean()),
    }),
    roles: ['agent'],
    cli: {
      positional: {
        field: 'session',
        required: true,
        description: 'Session ID',
      },
      flags: [
        {
          name: 'discard',
          field: 'discard',
          type: 'boolean',
          description: 'Discard pending drafts.',
        },
      ],
    },
    output: output<AgentView & { readonly ended: true }>(),
  },
  clean: {
    description: 'Remove ended sessions.',
    input: z.strictObject({}),
    roles: ['agent'],
    cli: {},
    output: output<{ readonly removed: number }>(),
  },
  stop: {
    description: 'Stop the server and retain saved sessions.',
    input: z.strictObject({}),
    roles: ['agent'],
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
    roles: ['owner'],
    output: output<OwnerSnapshot & { readonly reviewId: string }>(),
  },
  editDraft: {
    description: 'Edit a pending draft in the current session.',
    input: z.strictObject({
      id: nonempty(),
      draftVersion: z.int().check(z.gt(0)),
      patch: draftPatch,
    }),
    roles: ['owner'],
    output: output<OwnerSnapshot>(),
  },
  removeDraft: {
    description: 'Remove a pending draft from the current session.',
    input: z.strictObject({ id: nonempty() }),
    roles: ['owner'],
    output: output<OwnerSnapshot>(),
  },
  setInstruction: {
    description: 'Set the instruction for the next Send.',
    input: z.strictObject({ instruction: z.string() }),
    roles: ['owner'],
    output: output<OwnerSnapshot>(),
  },
  send: {
    description: 'Send the checked drafts and instruction to the agent.',
    input: z.strictObject({
      revision: nonempty(),
      checked: z.readonly(
        z.array(nonempty()).check(z.maxLength(LIMITS.pending)),
      ),
      resolution: z.optional(pageLookup),
    }),
    roles: ['owner'],
    output: output<OwnerSnapshot & { readonly feedback: Feedback }>(),
  },
  view: {
    description: 'Read the current owner view.',
    input: z.strictObject({}),
    roles: ['owner'],
    output: output<OwnerSnapshot>(),
  },
} satisfies Record<string, Operation>;

export type Name = keyof typeof operations;
export type Input<K extends Name> = z.input<(typeof operations)[K]['input']>;
export type Output<K extends Name> = (typeof operations)[K]['output'];
export type Streamed<K extends Name> = (typeof operations)[K] extends {
  stream: true;
}
  ? true
  : false;

/** Check membership before using an operation name from a request. */
export function isOperation(name: string): name is Name {
  return Object.hasOwn(operations, name);
}
