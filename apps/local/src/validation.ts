import type { ObjectValue } from '@humagent/contracts/schemas';
import { isObjectValue } from '@humagent/shared';

import { ensure } from '#local/errors';

export function object(
  value: unknown,
  name = 'Value',
): asserts value is ObjectValue {
  ensure(isObjectValue(value), `${name} must be an object`);
}
