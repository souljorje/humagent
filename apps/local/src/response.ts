import type { ServerResponse } from 'node:http';

import { errorDefinition, rpcErrors } from '@humagent/contracts/errors';
import { privateHeaders, protocolHeaders } from '@humagent/contracts/wire';

import { OperationError } from '#local/errors';

export function noStore(type: string, extra: Record<string, string> = {}) {
  return { 'content-type': type, ...privateHeaders, ...extra };
}

export const JSON_HEADERS = noStore('application/json', protocolHeaders);

export function failureStatus(error: unknown) {
  return errorDefinition(error instanceof OperationError ? error.code : 'ERROR')
    .status;
}

function failure(error: unknown) {
  return error instanceof OperationError
    ? { error: error.code, message: error.message }
    : { error: 'ERROR', message: rpcErrors.ERROR.message };
}

export function fail(error: unknown) {
  return Response.json(failure(error), {
    status: failureStatus(error),
    headers: JSON_HEADERS,
  });
}

export function notFound(): never {
  throw new OperationError('NOT_FOUND', 'Not found');
}

export function sendFailure(response: ServerResponse, error: unknown) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(failureStatus(error), JSON_HEADERS);
  response.end(JSON.stringify(failure(error)));
}
