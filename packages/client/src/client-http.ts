import { waitFrame } from '@humagent/contracts/schemas';
import {
  WAIT_CONTENT_TYPE,
  type WaitEvent,
  type WaitFrame,
} from '@humagent/contracts/wire';

import { RpcError } from './reply';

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
    if (!ended) reader.cancel().catch(() => {});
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
    response.body?.cancel().catch(() => {});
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
      (status === 'feedback' && openOnly) ||
      (status === 'completed' && !openOnly)
    )
      throw invalid('Wait result does not match the requested mode');
    if (
      session === undefined
        ? status === 'opened'
        : session !== frame.result.session
    )
      throw invalid('Wait result does not match the opened session');
    result = frame;
  }
  if (!result) throw invalid('Wait stream ended before the result');
  yield result;
}
