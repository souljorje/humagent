import { createElement } from '#workspace/dom';
import type { Json, Summary } from '#workspace/plugin-api';
import { textDiff } from '#workspace/text-diff';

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

/**
 * As in 0.4.0: a text change as a word diff, other answers as a list of labels and values, then the comment.
 * The row heading shows the title.
 */
export function renderSummary(
  element: HTMLElement,
  { items, comment }: Summary,
) {
  element.replaceChildren();
  let values: HTMLDListElement | undefined;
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
      values ??= element.appendChild(
        createElement('dl', { className: 'summary-values' }),
      );
      const term = createElement('dt', { textContent: label });
      // Screen readers and copied text read "label: value".
      term.append(
        createElement('span', { className: 'sr-only', textContent: ': ' }),
      );
      values.append(term, createElement('dd', { textContent: change(item) }));
    }
  }
  // As in 0.4.0, the comment follows the changes.
  if (comment) element.append(createElement('p', { textContent: comment }));
}
