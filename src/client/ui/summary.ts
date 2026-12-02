import { createElement } from '@/client/dom';
import { textDiff } from '@/client/text-diff';
import type { Json, Summary } from '@/plugin-api';

type Item = Summary['items'][number];

const display = (value: Json) =>
  typeof value === 'string' ? value : JSON.stringify(value);

/** The value of an item, after its old value when it has one. */
const change = ({ value, oldValue }: Item) =>
  (oldValue === undefined ? '' : display(oldValue) + ' → ') + display(value);

export function summaryText({ title, items, comment }: Summary) {
  const lines = items.map((item) => item.label + ': ' + change(item));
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
  for (const item of items) {
    const { label, value, oldValue } = item;
    if (typeof oldValue === 'string' && typeof value === 'string') {
      const line = createElement('p', {
        className: 'text-diff',
        ariaLabel: label + ': ' + change(item),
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
        change(item),
      );
      element.append(line);
    }
  }
  // As in 0.4.0, the comment follows the changes.
  if (comment) element.append(createElement('p', { textContent: comment }));
}
