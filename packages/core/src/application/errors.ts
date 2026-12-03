import type { SessionErrorCode } from '#session';

export type ErrorCode =
  | SessionErrorCode
  | 'CORRUPT_ARTIFACT'
  | 'FORBIDDEN'
  | 'INTERNAL_ERROR'
  | 'INTERRUPTED'
  | 'INVALID_PATH'
  | 'LISTENER_ACTIVE'
  | 'NOT_FOUND';

export class OperationError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OperationError';
  }
}

export function ensure(
  value: unknown,
  code: ErrorCode,
  message: string,
): asserts value {
  if (!value) throw new OperationError(code, message);
}
