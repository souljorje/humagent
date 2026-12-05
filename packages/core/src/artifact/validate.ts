import { ensure } from '#errors';

export function requireBoundedText(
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
