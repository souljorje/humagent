import type { ServerResponse } from 'node:http';

import { errorDefinition, rpcErrors } from '@humagent/contracts/errors';
import {
  CONTENT_TYPE_HEADER,
  JSON_MIME,
  privateHeaders,
  rpcResponseHeaders,
} from '@humagent/contracts/wire';
import { OperationError } from '@humagent/core/errors';

export const HTML_MIME = 'text/html';
export const HTML_UTF8 = `${HTML_MIME}; charset=utf-8`;
export const CSS_MIME = 'text/css';
export const SCRIPT_MIME = 'text/javascript';
export const CONTENT_LENGTH_HEADER = 'content-length';
export const CONTENT_ENCODING_HEADER = 'content-encoding';
export const CONTENT_SECURITY_POLICY_HEADER = 'content-security-policy';

export function noStore(type: string, extra: Record<string, string> = {}) {
  return { [CONTENT_TYPE_HEADER]: type, ...privateHeaders, ...extra };
}

export const JSON_HEADERS = {
  [CONTENT_TYPE_HEADER]: JSON_MIME,
  ...rpcResponseHeaders,
};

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
  throw new OperationError('NOT_FOUND', rpcErrors.NOT_FOUND.message);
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
