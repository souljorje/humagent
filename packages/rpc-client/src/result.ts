import { OperationError } from '@humagent/shared';
import { MalformedResponseError, ORPCError, ResponseError } from '@orpc/client';

export {
  createORPCErrorFromJson,
  ORPCError,
  safe,
  type InferClientError,
  type SafeResult,
} from '@orpc/client';

class HttpError extends OperationError<'HTTP_ERROR'> {
  constructor(readonly status: number) {
    super('HTTP_ERROR', `HTTP ${status}`);
  }
}

export function rpcStatus(error: unknown) {
  if (error instanceof HttpError) return error.status;
  const response = error instanceof ORPCError ? error.cause : error;
  if (response instanceof ResponseError) return response.response.status;
}

export function normalizeResultError(error: unknown) {
  if (error instanceof MalformedResponseError) {
    return new HttpError(error.response.status);
  }
  return error;
}
