import type { ObjectValue } from '@humagent/contracts/schemas';
import { ensure } from '@humagent/core/errors';
import { isObjectValue } from '@humagent/shared';

export function object(
  value: unknown,
  name = 'Value',
): asserts value is ObjectValue {
  ensure(isObjectValue(value), `${name} must be an object`);
}
