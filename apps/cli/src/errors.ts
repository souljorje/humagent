import type { ErrorCode } from '@humagent/contracts/errors';
import { ensureWithCode } from '@humagent/shared';

type CliErrorCode =
  | ErrorCode
  | 'INVALID_ARGUMENT'
  | 'SERVER_START_FAILED'
  | 'UNSUPPORTED_RUNTIME';

export const ensure: typeof ensureWithCode<CliErrorCode> = ensureWithCode;
