/** The page API: page code saves a draft with `window.humagent.submit()`. */
import type { Context } from '@/session';
import { errorMessage } from '@/shared/errors';
import { cloneJson, type Json, type ObjectValue } from '@/shared/json';

import {
  clipText,
  formSummary,
  type KeyedAnswers,
  saveDraft,
  SUMMARY_LIMITS,
} from './keyed';
import { type OwnerSession, writeBlock } from './session';
import type { Submissions } from './submissions';

/** The input of `window.humagent.submit()`. */
export interface PageSubmission {
  readonly data: ObjectValue;
  readonly comment?: string;
}

export interface PageApi {
  /** Save a draft from page code, and resolve to its review ID. */
  submit(input: PageSubmission): Promise<string>;
}

declare global {
  interface Window {
    /** The page API of Humagent. */
    humagent?: PageApi;
  }
}

/** What the page API needs from the started client. */
export interface PageApiClient {
  readonly session: OwnerSession;
  readonly submissions: Submissions;
  readonly context: () => Context;
}

/** Copy page input, or throw a message that names the invalid part. */
function readSubmission(input: unknown): PageSubmission {
  if (typeof input !== 'object' || input === null)
    throw new Error('Submit an object with data.');
  const { data, comment } = input as Record<string, unknown>;
  let copy: Json;
  try {
    copy = cloneJson(data as Json);
  } catch (cause) {
    throw new Error('The data must be a JSON object: ' + errorMessage(cause));
  }
  if (typeof copy !== 'object' || copy === null || Array.isArray(copy))
    throw new Error('The data must be a JSON object.');
  if (comment !== undefined && typeof comment !== 'string')
    throw new Error('The comment must be a string.');
  return { data: copy as ObjectValue, ...(comment ? { comment } : {}) };
}

function summaryValue(value: Json) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > SUMMARY_LIMITS.text ? clipText(text) : value;
}

function pageAnswers(data: ObjectValue): KeyedAnswers {
  return {
    values: data,
    title: 'Page submission',
    items: Object.entries(data)
      .slice(0, SUMMARY_LIMITS.items)
      .map(([label, value]) => ({
        label: label.trim() ? clipText(label) : 'Field',
        value: summaryValue(value),
      })),
  };
}

/** Save page input as a new form draft in the submissions queue, and resolve to its review ID. */
async function submitPage(
  { session, submissions, context }: PageApiClient,
  { data, comment }: PageSubmission,
) {
  const page = context();
  const answers = pageAnswers(data);
  const key = 'submit:' + crypto.randomUUID();
  let id: string | undefined;
  let failure: unknown;
  // The save reports its own refusal, so the queue keeps no failure for the key.
  await submissions.submit(key, async () => {
    if (session.connection() === 'connecting') await session.opened;
    const blocked = writeBlock(session, true);
    if (blocked) {
      failure = new Error(blocked);
      return;
    }
    return async (current) => {
      try {
        id = await saveDraft(
          session,
          key,
          answers,
          formSummary(answers, comment),
          page,
          current,
        );
      } catch (cause) {
        failure = cause;
      }
      return id !== undefined;
    };
  });
  if (id === undefined)
    throw failure ?? new Error('The draft could not be saved.');
  return id;
}

/** Define `window.humagent`. Calls wait for startup to finish. */
export function definePageApi() {
  const { promise, resolve } = Promise.withResolvers<PageApiClient | Error>();
  let result: PageApiClient | Error | undefined;
  window.humagent = {
    async submit(input) {
      const submission = readSubmission(input);
      const client = result ?? (await promise);
      if (client instanceof Error) throw client;
      return submitPage(client, submission);
    },
  };
  return (startup: PageApiClient | Error) => {
    result ??= startup;
    resolve(result);
  };
}
