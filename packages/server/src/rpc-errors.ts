import { rpcErrors } from '@humagent/contracts/errors';
import { OperationError } from '@humagent/shared';
import { ORPCError } from '@orpc/server';

export function rpcFailure(error: unknown) {
  if (error instanceof OperationError)
    return new ORPCError(error.code, {
      message: error.message,
      data: error.data,
    });
  if (error instanceof ORPCError)
    return error.code === 'BAD_REQUEST'
      ? new ORPCError('INVALID_INPUT', rpcErrors.INVALID_INPUT)
      : error;
  return new ORPCError('ERROR', rpcErrors.ERROR);
}
