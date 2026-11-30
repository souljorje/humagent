import type { Json, Summary } from '@/plugin-api';

const display = (value: Json) =>
  typeof value === 'string' ? value : JSON.stringify(value);

export function summaryText({ title, items, comment }: Summary) {
  const lines = items.map(
    ({ label, value, oldValue }) =>
      label +
      ': ' +
      (oldValue === undefined ? '' : display(oldValue) + ' → ') +
      display(value),
  );
  if (comment) lines.push(comment);
  return [title, ...lines].filter(Boolean).join('\n');
}
