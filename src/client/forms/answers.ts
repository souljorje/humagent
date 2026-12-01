import type { Json, ObjectValue } from '@/shared/json';

export const FORM_TOOL = 'form';

export function isMarkedFormAnswers(
  data: Json | undefined,
): data is ObjectValue {
  return (
    !!data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Object.values(data).every(
      (value) =>
        value === null ||
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (Array.isArray(value) &&
          value.every((item) => typeof item === 'string')),
    )
  );
}
