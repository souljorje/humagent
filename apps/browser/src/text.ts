import { LIMITS } from '@humagent/shared';

export function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= LIMITS.text;
}
