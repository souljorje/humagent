import type { ErrorCode } from '@humagent/contracts/errors';
import {
  ensureWithCode,
  OperationError as SharedOperationError,
} from '@humagent/shared';

export const ensure: typeof ensureWithCode<ErrorCode> = ensureWithCode;
export const OperationError = SharedOperationError<ErrorCode>;

export const INACTIVE_CLAIM = 'Agent claim is no longer active';
