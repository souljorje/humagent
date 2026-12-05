import type { ObjectValue } from '@humagent/contracts/review';
import { ensure } from '@humagent/core/errors';
import { isPlainObject } from '@humagent/shared';

export function ensurePlainObject(
  value: unknown,
  name = 'Value',
): asserts value is ObjectValue {
  ensure(isPlainObject(value), `${name} must be an object`);
}
