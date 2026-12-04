import { OperationError } from '@humagent/shared';
import { MalformedResponseError, ORPCError, ResponseError } from '@orpc/client';

export function rpcError(error: unknown) {
  if (error instanceof ORPCError) {
    const cause = error.cause;
    return Object.assign(
      new OperationError(error.code, error.message, error.data),
      {
        status:
          cause instanceof ResponseError ? cause.response.status : undefined,
      },
    );
  }
  if (error instanceof MalformedResponseError) {
    const { status } = error.response;
    return Object.assign(new OperationError('HTTP_ERROR', `HTTP ${status}`), {
      status,
    });
  }
  return error;
}
