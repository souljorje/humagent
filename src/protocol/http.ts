/** The wire format of replies to RPC calls. */
import * as z from 'zod/mini';
import type { Delivery } from '@/session';
import type {
  AgentView,
  ErrorBody,
  OpenedSession,
  WaitEvent,
  WaitFrame,
  WaitResult,
} from './contracts';
import { review } from './schemas';

export const WAIT_CONTENT_TYPE = 'application/x-ndjson';
const encoder = new TextEncoder();

/** A blank line can keep an idle HTTP wait open. */
export function encodeWaitFrame(frame: WaitFrame): Uint8Array<ArrayBuffer> {
  return encoder.encode(JSON.stringify(frame) + '\n');
}

export class RpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(`${code}: ${message}`);
    this.name = 'RpcError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isErrorBody(value: unknown): value is ErrorBody {
  return (
    isRecord(value) &&
    typeof value.error === 'string' &&
    typeof value.message === 'string'
  );
}

export async function replyError(response: Response): Promise<RpcError> {
  let value: unknown;
  try {
    value = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return isErrorBody(value)
    ? new RpcError(value.error, value.message, response.status)
    : new RpcError('HTTP_ERROR', `HTTP ${response.status}`, response.status);
}

function isOpened(value: unknown): value is OpenedSession {
  return (
    isRecord(value) &&
    typeof value.session === 'string' &&
    typeof value.url === 'string' &&
    typeof value.viewing === 'boolean' &&
    typeof value.note === 'string' &&
    isSource(value.source)
  );
}

function isSource(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.kind === 'file' || value.kind === 'url') &&
    typeof value.value === 'string'
  );
}

const feedbackBatch: z.ZodMiniType<Delivery['feedback'][number]> = z.object({
  id: z.string(),
  revision: z.string(),
  instruction: z.optional(z.string()),
  deliveries: z.number(),
  reviews: z.array(review),
});

const agentViewFields: z.ZodMiniType<Partial<Omit<AgentView, 'source'>>> =
  z.partial(
    z.object({
      id: z.string(),
      title: z.string(),
      createdAt: z.number(),
      ended: z.boolean(),
      instruction: z.string(),
      pending: z.array(review),
      sent: z.array(
        z.object({
          id: z.string(),
          reviewIds: z.array(z.string()),
          revision: z.string(),
          status: z.enum(['queued', 'delivered']),
        }),
      ),
      agent: z.enum(['idle', 'sent', 'connected', 'working']),
    }),
  );

function isResult(value: unknown): value is WaitResult {
  if (!isRecord(value) || typeof value.session !== 'string') return false;
  switch (value.status) {
    case 'ended':
    case 'interrupted':
      return true;
    case 'feedback':
      return (
        typeof value.receipt === 'string' &&
        Array.isArray(value.feedback) &&
        value.feedback.every(
          (batch) => feedbackBatch.safeParse(batch).success,
        ) &&
        isSource(value.source)
      );
    case undefined:
      return isOpened(value) && agentViewFields.safeParse(value).success;
    default:
      return false;
  }
}

function invalid(message: string) {
  return new RpcError('INVALID_RESPONSE', message);
}

function decodeFrame(line: string): WaitFrame {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw invalid('Invalid wait frame JSON');
  }
  if (isRecord(value)) {
    if (value.event === 'opened' && isOpened(value))
      return { ...value, event: 'opened' };
    if (value.event === 'result' && isResult(value.result))
      return { event: 'result', result: value.result };
    if (value.event === 'error' && isErrorBody(value))
      return { ...value, event: 'error' };
  }
  throw invalid('Invalid wait frame');
}

function decodeText(
  decoder: TextDecoder,
  value: Uint8Array | undefined,
  stream: boolean,
) {
  try {
    return decoder.decode(value, { stream });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw invalid('Invalid UTF-8 in wait stream');
  }
}

async function* readFrames(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let rest = '';
  let ended = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      ended = done;
      const text = rest + decodeText(decoder, value, !done);
      if (done) {
        if (text) throw invalid('Incomplete wait frame');
        return;
      }
      const lines = text.split('\n');
      rest = lines.pop()!;
      for (const line of lines) if (line.trim()) yield decodeFrame(line);
    }
  } finally {
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Yield the early open as it arrives and the single result at the end. */
export async function* readWait(
  response: Response,
  openOnly: boolean,
): AsyncGenerator<WaitEvent> {
  const contentType = response.headers
    .get('content-type')
    ?.split(';')[0]
    ?.trim()
    .toLowerCase();
  if (!response.body || contentType !== WAIT_CONTENT_TYPE) {
    void response.body?.cancel().catch(() => {});
    throw invalid('Expected a wait stream');
  }
  let session: string | undefined;
  let result: Extract<WaitEvent, { event: 'result' }> | undefined;
  for await (const frame of readFrames(response.body)) {
    if (result) throw invalid('Received a wait frame after the result');
    if (frame.event === 'error') throw new RpcError(frame.error, frame.message);
    if (frame.event === 'opened') {
      if (session !== undefined)
        throw invalid('Received a second opened event');
      session = frame.session;
      yield frame;
      continue;
    }
    const { status } =
      'status' in frame.result ? frame.result : { status: 'opened' };
    if (
      (status === 'opened' && !openOnly) ||
      (status === 'feedback' && openOnly)
    )
      throw invalid('Wait result does not match the requested mode');
    if (
      session === undefined
        ? status === 'feedback' || status === 'opened'
        : session !== frame.result.session
    )
      throw invalid('Wait result does not match the opened session');
    result = frame;
  }
  if (!result) throw invalid('Wait stream ended before the result');
  yield result;
}
