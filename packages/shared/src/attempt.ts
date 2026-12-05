import { isString } from './is';

type AttemptResult<T> =
  readonly [error: null, data: T] | readonly [error: Error, data: undefined];

export function attempt<T>(callback: () => T): AttemptResult<T> {
  try {
    return [null, callback()];
  } catch (cause) {
    const error = Error.isError(cause)
      ? cause
      : new Error(isString(cause) ? cause : 'A non-Error value was thrown', {
          cause,
        });
    return [error, undefined];
  }
}
