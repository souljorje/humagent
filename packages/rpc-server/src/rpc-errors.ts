import { rpcErrors } from '@humagent/contracts/errors';
import { OperationError } from '@humagent/shared';
import { ORPCError } from '@orpc/server';

export function rpcFailure(error: unknown, errors: object) {
  if (error instanceof ORPCError && error.code === 'BAD_REQUEST')
    return new ORPCError('INVALID_INPUT', rpcErrors.INVALID_INPUT);
  if (error instanceof OperationError && Object.hasOwn(errors, error.code))
    return new ORPCError(error.code, {
      message: error.message,
      data: error.data,
    });
  if (error instanceof ORPCError && Object.hasOwn(errors, error.code))
    return error;
  return new ORPCError('ERROR', rpcErrors.ERROR);
}
