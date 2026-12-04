import type { Target } from '@humagent/contracts/schemas';

import { containsMatch } from './mutations';
import { TARGET_ID_ATTRIBUTE, targetIdSelector } from './targets';

const GENERATED_PART = /^([a-z][\w-]*)(?:#(.+)|:nth-of-type\(\d+\))?$/i;
const CSS_ESCAPE = /\\(?:([0-9a-f]{1,6}) ?|([^\r\n\f]))/gi;

interface Locator {
  readonly id?: string;
  readonly idSelector?: string;
  readonly scope?: string;
  /** The parts of a generated selector, from the root to the target. */
  readonly parts?: readonly string[];
  readonly broad?: boolean;
}

function generatedId(escaped: string) {
  const id = escaped.replace(CSS_ESCAPE, (_, hex: string, char: string) =>
    hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char,
  );
  return CSS.escape(id) === escaped ? id : undefined;
}

export function watchLocator({ id, selector }: Target): Locator {
  const idSelector = id && targetIdSelector(id);
  if (!selector) return { id, idSelector };
  // Saved selectors outside the generated grammar can depend on any node.
  let scope: string | undefined;
  const parts: string[] = [];
  for (const part of selector.split(' > ')) {
    const match = GENERATED_PART.exec(part);
    if (!match) return { broad: true };
    const [, tag, escaped] = match;
    if (escaped) {
      if (parts.length || !(scope = generatedId(escaped)))
        return { broad: true };
      parts.push(part);
    } else parts.push(tag!);
  }
  return { id, idSelector, scope, parts };
}

function affectsLocator(
  { id, idSelector, scope, parts, broad }: Locator,
  {
    target,
    type,
    attributeName,
    oldValue,
    addedNodes,
    removedNodes,
  }: MutationRecord,
) {
  if (broad) return true;
  const element = target instanceof Element ? target : target.parentElement;
  if (type === 'attributes') {
    if (attributeName !== 'id' && attributeName !== TARGET_ID_ATTRIBUTE)
      return false;
    const value =
      element && Element.prototype.getAttribute.call(element, attributeName);
    return (
      (attributeName === 'id' &&
        [id, scope].some(
          (key) => key && (oldValue === key || value === key),
        )) ||
      (attributeName === TARGET_ID_ATTRIBUTE &&
        !!id &&
        (oldValue === id || value === id))
    );
  }

  if (
    element &&
    ((idSelector && Element.prototype.closest.call(element, idSelector)) ||
      (parts && Element.prototype.closest.call(element, parts.join(' > '))))
  )
    return true;
  if (type !== 'childList') return false;

  // A direct sibling can change a positional segment of the path.
  return [...addedNodes, ...removedNodes].some(
    (node) =>
      (!!idSelector && containsMatch(node, idSelector)) ||
      (node instanceof Element &&
        !!parts?.some((child, index) => {
          if (!index) return containsMatch(node, child);
          const parent = parts.slice(0, index).join(' > ');
          return (
            !!element &&
            Element.prototype.matches.call(element, parent) &&
            Element.prototype.matches.call(node, child)
          );
        })),
  );
}

export function invalidates(
  records: readonly MutationRecord[],
  elements: ReadonlySet<Element>,
  locators: readonly Locator[],
) {
  return records.some((record) => {
    const target = record.target;
    for (const element of elements) {
      if (
        Node.prototype.contains.call(element, target) ||
        (record.type === 'attributes' &&
          Node.prototype.contains.call(target, element)) ||
        (record.type === 'childList' &&
          [...record.removedNodes].some((node) =>
            Node.prototype.contains.call(node, element),
          ))
      )
        return true;
    }
    return locators.some((locator) => affectsLocator(locator, record));
  });
}
