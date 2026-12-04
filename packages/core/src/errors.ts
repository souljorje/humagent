import type { ErrorCode } from '@humagent/contracts/errors';
import {
  ensure as assert,
  OperationError as SharedOperationError,
} from '@humagent/shared';

export const ensure: typeof assert<ErrorCode> = assert;
export const OperationError = SharedOperationError<ErrorCode>;

export const ARTIFACT_ENDED = 'Artifact has ended';
export const INACTIVE_ATTEMPT = 'Processing attempt is no longer active';
