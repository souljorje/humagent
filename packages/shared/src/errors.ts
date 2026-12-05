export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const DEFAULT_ERROR_CODE = 'INVALID_INPUT';

export class OperationError<Code extends string = string> extends Error {
  declare readonly status?: number;

  constructor(
    readonly code: Code,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'OperationError';
  }
}

export function ensureWithCode<Code extends string>(
  value: unknown,
  message: string,
  code?: Code,
): asserts value {
  if (!value) throw new OperationError(code ?? DEFAULT_ERROR_CODE, message);
}
