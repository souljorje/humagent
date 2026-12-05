import { LIMITS } from '@humagent/shared';

import { agentClaimConflict } from './agent';
import { JSON_MIME, PROTOCOL_CHANGED } from './wire';

function rpcError(status: number, message?: string) {
  return { status, message };
}

const errorDefinitions = {
  CLAIM_CONFLICT: { status: 409, data: agentClaimConflict },
  CONTENT_TYPE: rpcError(415, `Expected ${JSON_MIME}`),
  CORRUPT_ARTIFACT: rpcError(500),
  DRAFT_NOT_FOUND: rpcError(404),
  EMPTY_SEND: rpcError(400),
  ERROR: rpcError(500, 'Request failed'),
  FORBIDDEN: rpcError(403),
  INTERRUPTED: rpcError(503),
  INVALID_INPUT: rpcError(400, 'Invalid operation input'),
  INVALID_JSON: rpcError(400, 'Malformed JSON'),
  INVALID_PATH: rpcError(400),
  INVALID_SELECTION: rpcError(400),
  LIMIT_REACHED: rpcError(413),
  REVIEW_NOT_FOUND: rpcError(404),
  FINAL_CONFLICT: rpcError(409),
  NOT_WITHDRAWABLE: rpcError(409),
  LISTENER_ACTIVE: { status: 409, data: agentClaimConflict },
  NOT_FOUND: { status: 404, message: 'Not found' },
  OPERATION_CONFLICT: rpcError(409),
  PROTOCOL_MISMATCH: rpcError(409, PROTOCOL_CHANGED),
  STALE_ACTION: rpcError(409),
  STALE_CLAIM: rpcError(409),
  STALE_DRAFT: rpcError(409),
  STALE_INSTRUCTION: rpcError(409),
  STALE_RECEIPT: rpcError(409),
  TOO_LARGE: rpcError(413, `Body exceeds ${LIMITS.rpcBody / 1024} KiB`),
  UNAUTHORIZED: rpcError(401),
};

const httpErrors = {
  SERVER_ACTIVE: rpcError(409),
  UPGRADE_REQUIRED: rpcError(426),
  UPSTREAM: rpcError(502),
  UPSTREAM_REDIRECT: rpcError(502),
};

type ErrorDefinitions = typeof errorDefinitions;
interface RpcErrors extends ErrorDefinitions {}
export const rpcErrors: RpcErrors = errorDefinitions;

export const requestErrors = {
  UNAUTHORIZED: rpcErrors.UNAUTHORIZED,
  FORBIDDEN: rpcErrors.FORBIDDEN,
  PROTOCOL_MISMATCH: rpcErrors.PROTOCOL_MISMATCH,
  CONTENT_TYPE: rpcErrors.CONTENT_TYPE,
  TOO_LARGE: rpcErrors.TOO_LARGE,
  INVALID_JSON: rpcErrors.INVALID_JSON,
  INVALID_INPUT: rpcErrors.INVALID_INPUT,
  ERROR: rpcErrors.ERROR,
};

const artifactErrors = {
  NOT_FOUND: rpcErrors.NOT_FOUND,
  CORRUPT_ARTIFACT: rpcErrors.CORRUPT_ARTIFACT,
};

type RequestErrors = typeof requestErrors;
type ArtifactErrors = typeof artifactErrors;
export type CapabilityError = Exclude<
  keyof RpcErrors,
  keyof RequestErrors | keyof ArtifactErrors
>;

export type CapabilityErrors<
  K extends CapabilityError,
  A extends boolean,
> = RequestErrors &
  Pick<RpcErrors, K> &
  (A extends false ? object : ArtifactErrors);

export function capabilityErrors<K extends CapabilityError, A extends boolean>(
  codes: readonly K[],
  options?: { readonly artifact: A },
): CapabilityErrors<K, A> {
  // Each extra code comes from rpcErrors, and only Stop omits artifact errors.
  return {
    ...requestErrors,
    ...(options?.artifact === false ? {} : artifactErrors),
    ...Object.fromEntries(codes.map((code) => [code, rpcErrors[code]])),
  } as CapabilityErrors<K, A>;
}

const errors = { ...rpcErrors, ...httpErrors };
export type ErrorCode = keyof typeof errors;

export function errorDefinition(code: string) {
  return Object.hasOwn(errors, code)
    ? errors[code as ErrorCode]
    : rpcErrors.ERROR;
}

export const rpcErrorStatuses = Object.fromEntries(
  Object.entries(errorDefinitions).map(([code, definition]) => [
    code,
    definition.status,
  ]),
);
