import type { SessionErrorCode } from './types';

export class Failure extends Error {
  constructor(
    readonly code: SessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'Failure';
  }
}

export function ensure(
  value: unknown,
  message: string,
  code: SessionErrorCode = 'INVALID_INPUT',
): asserts value {
  if (!value) throw new Failure(code, message);
}

export function text(
  value: string,
  name: string,
  limit: number,
  allowEmpty = false,
): string {
  ensure(
    (allowEmpty || value.trim().length > 0) && value.length <= limit,
    `${name} must be ${allowEmpty ? 0 : 1}–${limit} characters`,
  );
  return value;
}
