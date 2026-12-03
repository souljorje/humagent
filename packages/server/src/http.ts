import { rpcErrors } from '@humagent/contracts/errors';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '@humagent/contracts/wire';
import { type ErrorCode, OperationError } from '@humagent/core/errors';

import { Failure } from './validation';

export const noStore = (type: string, extra: Record<string, string> = {}) => ({
  'content-type': type,
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  ...extra,
});

export const protocolHeaders = { [PROTOCOL_HEADER]: PROTOCOL_VERSION };
export const JSON_HEADERS = noStore('application/json', protocolHeaders);

const operationErrors: Record<ErrorCode, { status: number }> = rpcErrors;

export function failure(error: unknown) {
  return error instanceof Failure || error instanceof OperationError
    ? { error: error.code, message: error.message }
    : { error: 'ERROR', message: 'Request failed' };
}

export function failureStatus(error: unknown) {
  if (error instanceof Failure) return error.status;
  if (error instanceof OperationError)
    return operationErrors[error.code].status;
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
