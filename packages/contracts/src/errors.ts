import { attemptConflict } from './schemas';

function rpcError(status: number, message?: string) {
  return { status, message };
}

export const rpcErrors = {
  ATTEMPT_CONFLICT: { status: 409, data: attemptConflict },
  CONTENT_TYPE: rpcError(415, 'Expected application/json'),
  CORRUPT_ARTIFACT: rpcError(500),
  DRAFT_NOT_FOUND: rpcError(404),
  EMPTY_SEND: rpcError(400),
  ENDED: rpcError(410),
  ERROR: rpcError(500, 'Request failed'),
  FORBIDDEN: rpcError(403),
  INTERNAL_ERROR: rpcError(500),
  INTERRUPTED: rpcError(503),
  INVALID_INPUT: rpcError(400, 'Invalid operation input'),
  INVALID_JSON: rpcError(400, 'Malformed JSON'),
  INVALID_PATH: rpcError(400),
  INVALID_SELECTION: rpcError(400),
  LISTENER_ACTIVE: { status: 409, data: attemptConflict },
  NOT_FOUND: rpcError(404),
  OPERATION_CONFLICT: rpcError(409),
  PROTOCOL_MISMATCH: rpcError(409),
  SESSION_FULL: rpcError(413),
  STALE_ATTEMPT: rpcError(409),
  STALE_DRAFT: rpcError(409),
  STALE_MODE: rpcError(409),
  STALE_RECEIPT: rpcError(409),
  TOO_LARGE: rpcError(413, 'Body exceeds 256 KiB'),
  UNAUTHORIZED: rpcError(401),
};

export const rpcErrorStatuses = Object.fromEntries(
  Object.entries(rpcErrors).map(([code, definition]) => [
    code,
    definition.status,
  ]),
);
