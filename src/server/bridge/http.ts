import type { ServerResponse } from 'node:http';

import { noStore } from '@/server/http-headers';
import { cloneJson } from '@/shared/json';
import { ensure, Failure } from '@/shared/validate';

export const JSON_HEADERS = noStore('application/json');

// RFC 9110 allows empty parameter slots.
const TOKEN = String.raw`[!#$%&'*+.^_\x60|~0-9a-z-]+`;
const QUOTED = String.raw`"(?:[\t\x20\x21\x23-\x5b\x5d-\x7e\x80-\xff]|\\[\t\x20-\x7e\x80-\xff])*"`;
const JSON_MEDIA_TYPE = new RegExp(
  String.raw`^[ \t]*application/json[ \t]*(?:;[ \t]*(?:${TOKEN}=(?:${TOKEN}|${QUOTED})[ \t]*)?)*$`,
  'i',
);

async function bodyText(stream: Request['body'], maxKiB: number) {
  if (!stream) return '';
  const limit = maxKiB * 1024;
  const buffer = new ArrayBuffer(0, { maxByteLength: limit });
  const bytes = new Uint8Array(buffer);
  const reader = stream.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      const length = offset + chunk.byteLength;
      if (length > limit) {
        reader.cancel().catch(() => {});
        throw new Failure(413, 'TOO_LARGE', `Body exceeds ${maxKiB} KiB`);
      }
      if (length > bytes.length)
        buffer.resize(Math.min(limit, Math.max(length, bytes.length * 2)));
      bytes.set(chunk, offset);
      offset = length;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(0, offset),
    );
  } finally {
    reader.releaseLock();
  }
}

export async function jsonBody(req: Request): Promise<unknown> {
  ensure(
    JSON_MEDIA_TYPE.test(req.headers.get('content-type') ?? ''),
    'Expected application/json',
    'CONTENT_TYPE',
    415,
  );
  let value: unknown;
  try {
    value = JSON.parse(await bodyText(req.body, 256));
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(400, 'INVALID_JSON', 'Malformed JSON');
  }
  try {
    return cloneJson(value);
  } catch (error) {
    throw new Failure(400, 'INVALID_INPUT', (error as Error).message);
  }
}

export function failure(error: unknown) {
  return error instanceof Failure
    ? { error: error.code, message: error.message }
    : { error: 'ERROR', message: 'Request failed' };
}

export function fail(error: unknown) {
  return Response.json(failure(error), {
    status: error instanceof Failure ? error.status : 500,
    headers: JSON_HEADERS,
  });
}

export function sendFailure(response: ServerResponse, error: unknown) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(
    error instanceof Failure ? error.status : 500,
    JSON_HEADERS,
  );
  response.end(JSON.stringify(failure(error)));
}

export function notFound(): never {
  throw new Failure(404, 'NOT_FOUND', 'Not found');
}
