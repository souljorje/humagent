import { MalformedResponseError, ORPCError, ResponseError } from '@orpc/client';

export class RpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export function rpcError(error: unknown) {
  if (error instanceof ORPCError) {
    const cause = error.cause;
    return new RpcError(
      error.code,
      error.message,
      cause instanceof ResponseError ? cause.response.status : undefined,
      error.data,
    );
  }
  if (error instanceof MalformedResponseError) {
    const { status } = error.response;
    return new RpcError('HTTP_ERROR', `HTTP ${status}`, status);
  }
  return error;
}
