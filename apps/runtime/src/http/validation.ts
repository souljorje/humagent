import type { ObjectValue } from '@humagent/contracts/review';
import { ensure } from '@humagent/core/errors';
import { isObjectValue } from '@humagent/shared';

export function ensurePlainObject(
  value: unknown,
  name = 'Value',
): asserts value is ObjectValue {
  ensure(isObjectValue(value), `${name} must be an object`);
}
