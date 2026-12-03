import type { ObjectValue } from '@humagent/contracts/values';
import { ensure } from '@humagent/server/validation';

export function object(
  value: unknown,
  name = 'Value',
): asserts value is ObjectValue {
  ensure(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    `${name} must be an object`,
  );
}
