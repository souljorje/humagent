import { createElement } from '@/client/dom';
import { textDiff } from '@/client/text-diff';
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

export function renderSummary(
  element: HTMLElement,
  { title, items, comment }: Summary,
  toolLabel: string,
) {
  element.replaceChildren();
  if (title && title !== toolLabel)
    element.append(createElement('p', { textContent: title }));
  for (const { label, value, oldValue } of items) {
    if (typeof oldValue === 'string' && typeof value === 'string') {
      const line = createElement('p', {
        className: 'text-diff',
        ariaLabel: label + ': ' + oldValue + ' → ' + value,
      });
      for (const { kind, text } of textDiff(oldValue, value)) {
        const tag = kind === 'add' ? 'ins' : kind === 'remove' ? 'del' : 'span';
        line.append(createElement(tag, { textContent: text }));
      }
      element.append(line);
    } else {
      const line = createElement('p');
      line.append(
        createElement('strong', { textContent: label + ': ' }),
        oldValue === undefined
          ? display(value)
          : display(oldValue) + ' → ' + display(value),
      );
      element.append(line);
    }
  }
  // As in 0.4.0, the comment follows the changes.
  if (comment) element.append(createElement('p', { textContent: comment }));
}
