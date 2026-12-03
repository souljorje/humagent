import { cloneJson } from '@humagent/contracts/values';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '@humagent/contracts/wire';
import { type ErrorCode, OperationError } from '@humagent/core/errors';
import type { SessionErrorCode } from '@humagent/core/session';

import { ensure, Failure } from './validation';

export const noStore = (type: string, extra: Record<string, string> = {}) => ({
  'content-type': type,
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  ...extra,
});

export const protocolHeaders = { [PROTOCOL_HEADER]: PROTOCOL_VERSION };
export const JSON_HEADERS = noStore('application/json', protocolHeaders);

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

const MODEL_STATUS = {
  ATTEMPT_CONFLICT: 409,
  OPERATION_CONFLICT: 409,
  STALE_ATTEMPT: 409,
  DRAFT_NOT_FOUND: 404,
  EMPTY_SEND: 400,
  ENDED: 410,
  INVALID_INPUT: 400,
  INVALID_SELECTION: 400,
  SESSION_FULL: 413,
  STALE_DRAFT: 409,
  STALE_RECEIPT: 409,
} satisfies Record<SessionErrorCode, number>;

const OPERATION_STATUS: Record<ErrorCode, number> = {
  ...MODEL_STATUS,
  CORRUPT_ARTIFACT: 500,
  FORBIDDEN: 403,
  INTERNAL_ERROR: 500,
  INTERRUPTED: 503,
  INVALID_PATH: 400,
  LISTENER_ACTIVE: 409,
  NOT_FOUND: 404,
};

export function failure(error: unknown) {
  return error instanceof Failure || error instanceof OperationError
    ? { error: error.code, message: error.message }
    : { error: 'ERROR', message: 'Request failed' };
}

export function failureStatus(error: unknown) {
  if (error instanceof Failure) return error.status;
  if (error instanceof OperationError) return OPERATION_STATUS[error.code];
  return 500;
}

export function fail(error: unknown) {
  return Response.json(failure(error), {
    status: failureStatus(error),
    headers: JSON_HEADERS,
  });
}

export function notFound(): never {
  throw new Failure(404, 'NOT_FOUND', 'Not found');
}
