/** JSON requests and replies of the control routes. */
import type { Env, MiddlewareHandler, TypedResponse } from 'hono';

import { noStore } from '@/server/assets';
import { parseJson } from '@/server/validate';
import { LIMITS } from '@/shared/feedback';
import type { ObjectValue } from '@/shared/json';
import { ensure, Failure, object } from '@/shared/validate';

export const JSON_HEADERS = noStore('application/json');

// RFC 9110 allows empty parameter slots.
const TOKEN = String.raw`[!#$%&'*+.^_\x60|~0-9a-z-]+`;
const QUOTED = String.raw`"(?:[\t\x20\x21\x23-\x5b\x5d-\x7e\x80-\xff]|\\[\t\x20-\x7e\x80-\xff])*"`;
const JSON_MEDIA_TYPE = new RegExp(
  String.raw`^[ \t]*application/json[ \t]*(?:;[ \t]*(?:${TOKEN}=(?:${TOKEN}|${QUOTED})[ \t]*)?)*$`,
  'i',
);

export type JsonReply<T> = Response & TypedResponse<T, 200, 'json'>;

/** Preserve the recursive JSON types of the control contracts in Hono RPC. */
export function json<T extends object>(value: T): JsonReply<T> {
  return Response.json(value, { headers: JSON_HEADERS }) as JsonReply<T>;
}

async function bodyText(stream: Request['body']) {
  if (!stream) return '';
  const buffer = new ArrayBuffer(0, { maxByteLength: LIMITS.bodyBytes });
  const bytes = new Uint8Array(buffer);
  const reader = stream.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      const length = offset + chunk.byteLength;
      if (length > LIMITS.bodyBytes) {
        void reader.cancel().catch(() => {});
        throw new Failure(413, 'TOO_LARGE', 'Body exceeds 256 KiB');
      }
      if (length > bytes.length)
        buffer.resize(
          Math.min(LIMITS.bodyBytes, Math.max(length, bytes.length * 2)),
        );
      bytes.set(chunk, offset);
      offset = length;
    }
    return Buffer.from(buffer, 0, offset).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

/** The JSON object of a request, within the byte limit. */
async function body(req: Request) {
  ensure(
    JSON_MEDIA_TYPE.test(req.headers.get('content-type') ?? ''),
    'Expected application/json',
    'CONTENT_TYPE',
    415,
  );
  const value = parseJson(await bodyText(req.body));
  object(value);
  return value;
}

/** The client sends T. Each handler checks the fields it uses. */
export function jsonBody<
  T extends object = Record<string, never>,
>(): MiddlewareHandler<
  Env,
  string,
  { in: { json: T }; out: { json: ObjectValue } }
> {
  return async ({ req }, next) => {
    req.addValidatedData('json', await body(req.raw));
    await next();
  };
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
