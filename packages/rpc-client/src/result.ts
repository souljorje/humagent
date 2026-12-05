import { OperationError } from '@humagent/shared';
import { MalformedResponseError, ORPCError, ResponseError } from '@orpc/client';

export {
  ORPCError,
  safe,
  type InferClientError,
  type SafeResult,
} from '@orpc/client';

export function rpcStatus(error: unknown) {
  if (error instanceof OperationError) return error.status;
  const response = error instanceof ORPCError ? error.cause : error;
  if (response instanceof ResponseError) return response.response.status;
}

export function normalizeResultError(error: unknown) {
  if (error instanceof MalformedResponseError) {
    const { status } = error.response;
    return Object.assign(new OperationError('HTTP_ERROR', `HTTP ${status}`), {
      status,
    });
  }
  return error;
}
