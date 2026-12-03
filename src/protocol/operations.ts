/** The inputs and results for each RPC operation. */
import * as z from 'zod/mini';

import { LIMITS } from '@/shared/limits';
import type { Feedback } from '@/shared/reviews';

import type {
  AgentView,
  OwnerSnapshot,
  StatusResult,
  WaitEvent,
} from './contracts';
import { draftPatch, jsonValue, marker, reviewInput } from './schemas';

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
const sessionId = () => z.string().check(z.regex(/^[\w-]+$/));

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
        z.meta({ description: 'HTML file or HTTP localhost app' }),
      ),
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
        { name: 'done', field: 'done' },
        { name: 'network', field: 'network' },
        { name: 'no-wait', field: 'openOnly' },
      ],
    },
    output: output<WaitEvent>(),
  },
  status: {
    description: 'Show all sessions or one session.',
    input: z.strictObject({
      session: z
        .optional(sessionId())
        .check(z.meta({ description: 'Session ID' })),
    }),
    cli: { positional: { field: 'session' } },
    output: output<StatusResult>(),
  },
  end: {
    description: 'End a session and retain unfinished feedback.',
    input: z.strictObject({
      session: sessionId().check(z.meta({ description: 'Session ID' })),
      discard: z
        .optional(z.boolean())
        .check(z.meta({ description: 'Discard pending drafts.' })),
    }),
    cli: {
      positional: { field: 'session' },
      flags: [{ name: 'discard', field: 'discard' }],
    },
    output: output<AgentView & { readonly ended: true }>(),
  },
  clean: {
    description: 'Remove ended sessions.',
    input: z.strictObject({}),
    cli: {},
    output: output<{ readonly removed: number }>(),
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
    description: 'Send the checked drafts and instruction to the agent.',
    input: z.strictObject({
      revision: nonempty(),
      checked: z.readonly(
        z.array(nonempty()).check(z.maxLength(LIMITS.pending)),
      ),
    }),
    output: output<OwnerSnapshot & { readonly feedback: Feedback }>(),
  },
  endSession: {
    description:
      'End the current session. Unfinished sent feedback stays for the agent.',
    input: z.strictObject({
      discard: z
        .optional(z.boolean())
        .check(z.meta({ description: 'Discard pending drafts.' })),
    }),
    output: output<OwnerSnapshot>(),
  },
  view: {
    description: 'Read the current owner view.',
    input: z.strictObject({}),
    output: output<OwnerSnapshot>(),
  },
});

export type Name = keyof typeof operations;
/** The operations exposed by the agent CLI. */
export type AgentName = {
  [K in Name]: 'cli' extends keyof (typeof operations)[K] ? K : never;
}[Name];
export type Input<K extends Name> = z.input<(typeof operations)[K]['input']>;
export type Output<K extends Name> = (typeof operations)[K]['output'];
export type AgentInput<K extends AgentName> = Input<K>;
export type AgentOutput<K extends AgentName> = Output<K>;

/** Check membership before using an operation name from a request. */
export function isOperation(name: string): name is Name {
  return Object.hasOwn(operations, name);
}
