/** The wire format of replies to RPC calls. */
import type { WaitEvent, WaitFrame } from './contracts';
import { errorBody, waitFrame } from './schemas';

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

export async function replyError(response: Response): Promise<RpcError> {
  let value: unknown;
  try {
    value = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const parsed = errorBody.safeParse(value);
  return parsed.success
    ? new RpcError(parsed.data.error, parsed.data.message, response.status)
    : new RpcError('HTTP_ERROR', `HTTP ${response.status}`, response.status);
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
  const parsed = waitFrame.safeParse(value);
  if (!parsed.success) throw invalid('Invalid wait frame');
  return parsed.data;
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
    const status = frame.result.status ?? 'opened';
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
