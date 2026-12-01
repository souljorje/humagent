import type { Target } from '@/session';

const GENERATED_PART = /^([a-z][\w-]*)(?:#(.+)|:nth-of-type\(\d+\))?$/i;
const CSS_ESCAPE = /\\(?:([0-9a-f]{1,6}) ?|([^\r\n\f]))/gi;

interface Locator {
  readonly id?: string;
  readonly idSelector?: string;
  readonly scope?: string;
  readonly path?: string;
  readonly segments?: readonly { parent: string; child: string }[];
  readonly broad?: boolean;
}

function generatedId(escaped: string) {
  const id = escaped.replace(CSS_ESCAPE, (_, hex: string, char: string) =>
    hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char,
  );
  return CSS.escape(id) === escaped ? id : undefined;
}

export function watchLocator({ id, selector }: Target): Locator {
  const idSelector =
    id && `#${CSS.escape(id)},[data-humagent-id="${CSS.escape(id)}"]`;
  if (!selector) return { id, idSelector };
  // Saved selectors outside the generated grammar can depend on any node.
  let scope: string | undefined;
  const path: string[] = [];
  for (const part of selector.split(' > ')) {
    const match = GENERATED_PART.exec(part);
    if (!match) return { broad: true };
    const [, tag, escaped] = match;
    if (escaped) {
      if (path.length || !(scope = generatedId(escaped)))
        return { broad: true };
      path.push(part);
    } else path.push(tag!);
  }
  return {
    id,
    idSelector,
    scope,
    path: path.join(' > '),
    segments: path.map((child, index) => ({
      parent: path.slice(0, index).join(' > '),
      child,
    })),
  };
}

function has(node: Node, selector: string) {
  return (
    node instanceof Element &&
    (Element.prototype.matches.call(node, selector) ||
      !!Element.prototype.querySelector.call(node, selector))
  );
}

function affectsLocator(
  { id, idSelector, scope, path, segments, broad }: Locator,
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
    if (attributeName !== 'id' && attributeName !== 'data-humagent-id')
      return false;
    const value =
      element && Element.prototype.getAttribute.call(element, attributeName);
    return (
      (attributeName === 'id' &&
        [id, scope].some(
          (key) => key && (oldValue === key || value === key),
        )) ||
      (attributeName === 'data-humagent-id' &&
        !!id &&
        (oldValue === id || value === id))
    );
  }

  if (
    element &&
    ((idSelector && Element.prototype.closest.call(element, idSelector)) ||
      (path && Element.prototype.closest.call(element, path)))
  )
    return true;
  if (type !== 'childList') return false;

  // A direct sibling can change a positional segment of the path.
  return [...addedNodes, ...removedNodes].some(
    (node) =>
      (!!idSelector && has(node, idSelector)) ||
      (node instanceof Element &&
        segments?.some(({ parent, child }) =>
          parent
            ? element &&
              Element.prototype.matches.call(element, parent) &&
              Element.prototype.matches.call(node, child)
            : has(node, child),
        )),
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
