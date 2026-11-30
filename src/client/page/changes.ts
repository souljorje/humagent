import type { ChangeContext, ChangeType, Json, PluginApi } from '@/plugin-api';
import { LIMITS } from '@/shared/limits';

const noop = () => {};

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= LIMITS.text;
}

function describe(label: string, { value, oldValue }: ChangeContext) {
  return { label, value, ...(oldValue === undefined ? {} : { oldValue }) };
}

/** Track writes even when the source adopts the exact preview value. */
function ownedWrite(
  node: Node,
  options: MutationObserverInit,
  write: () => void,
  restore: () => void,
  affectsWrite: (record: MutationRecord) => boolean = () => true,
) {
  write();
  let owned = true;
  const observer = new MutationObserver((records) => {
    owned &&= !records.some(affectsWrite);
  });
  observer.observe(node, options);
  return () => {
    const unchanged = owned && !observer.takeRecords().some(affectsWrite);
    observer.disconnect();
    if (unchanged) restore();
  };
}

const textChange: PluginApi['textChange'] = {
  validate: isText,
  describe: (change) => describe('Text', change),
  properties: ({ textNode, textNodeIndex }) =>
    textNode ? ['text:' + (textNodeIndex ?? 0)] : [],
  apply({ textNode, value }) {
    if (!textNode || !isText(value) || textNode.data === value) return noop;
    const original = textNode.data;
    return ownedWrite(
      textNode,
      { characterData: true },
      () => {
        textNode.data = value;
      },
      () => {
        textNode.data = original;
      },
    );
  },
};

type Styles = { readonly [property: string]: string };
const CSS_VALUE =
  /[\\;{}]|\/\*|\b(?:url|src|image|(?:-webkit-)?image-set|var|attr|paint|element)\s*\(/i;

function isStyle(value: Json): value is Styles {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([property, item]) =>
        /^-?[a-z][a-z0-9-]*$/.test(property) &&
        property !== 'all' &&
        isText(item) &&
        !CSS_VALUE.test(item) &&
        CSS.supports(property, item || 'initial'),
    )
  );
}

function styleOf(element: Element) {
  return element instanceof HTMLElement || element instanceof SVGElement
    ? element.style
    : undefined;
}

function readStyle(style: CSSStyleDeclaration, property: string) {
  return [
    style.getPropertyValue(property),
    style.getPropertyPriority(property),
  ] as const;
}

/** Expand shorthands before comparing or applying properties. */
function declarations(value: Styles) {
  const parser = document.createElement('div').style;
  const entries = new Map<string, string>();
  for (const [property, item] of Object.entries(value)) {
    parser.setProperty(property, item || 'initial');
    for (const name of Array.from(parser))
      entries.set(name, item ? parser.getPropertyValue(name) : '');
    parser.cssText = '';
  }
  return entries;
}

type StyleEntry = readonly [property: string, value: string, priority?: string];

function matchingStyle(
  style: CSSStyleDeclaration,
  property: string,
  [value, priority]: ReturnType<typeof readStyle>,
) {
  return (
    style.getPropertyValue(property) === value &&
    style.getPropertyPriority(property) === priority
  );
}

function trackStyleReplacement(
  style: CSSStyleDeclaration,
  replaced: () => void,
) {
  const own = Object.getOwnPropertyDescriptor(style, 'cssText');
  const descriptor =
    own ??
    Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'cssText');
  const write = descriptor?.set;
  if (!write || (own ? !own.configurable : !Object.isExtensible(style)))
    return noop;
  // A cssText assignment can look identical to a single-property mutation.
  const set = (value: string) => {
    write.call(style, value);
    replaced();
  };
  Object.defineProperty(style, 'cssText', { ...descriptor, set });
  return () => {
    if (Object.getOwnPropertyDescriptor(style, 'cssText')?.set !== set) return;
    if (own) Object.defineProperty(style, 'cssText', own);
    else Reflect.deleteProperty(style, 'cssText');
  };
}

function writeStyles(element: Element, entries: readonly StyleEntry[]) {
  const style = styleOf(element);
  if (!style || !entries.length) return noop;
  const originalAttribute = element.getAttribute('style');
  const before = entries.map(([key]) => readStyle(style, key));
  for (const [key, value, priority] of entries)
    style.setProperty(key, value, priority);
  const after = entries.map(([key]) => readStyle(style, key));
  let replaced = false;
  const untrack = trackStyleReplacement(style, () => {
    replaced = true;
  });

  // Keep style changes to unrelated properties. A source rewrite of the same
  // declaration also takes ownership when the browser reports the mutation.
  // Chromium can omit the mutation for a same-value CSS write, so undo may
  // restore the earlier value even after the source repeats the preview value.
  const snapshots: (string | null)[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) snapshots.push(record.oldValue);
  });
  observer.observe(element, {
    attributeFilter: ['style'],
    attributeOldValue: true,
  });
  return () => {
    untrack();
    for (const record of observer.takeRecords())
      snapshots.push(record.oldValue);
    observer.disconnect();
    if (replaced) return;
    const current = element.getAttribute('style');
    const parser = document.createElement('div').style;
    const owned = entries.map(([key], index) =>
      matchingStyle(style, key, after[index]!),
    );
    for (const [index, snapshot] of snapshots.entries()) {
      const repeated =
        snapshot ===
        (index + 1 < snapshots.length ? snapshots[index + 1] : current);
      parser.cssText = snapshot ?? '';
      for (const [index, [key]] of entries.entries())
        owned[index] &&= !repeated && matchingStyle(parser, key, after[index]!);
    }
    for (const [index, [key]] of entries.entries()) {
      const [value, priority] = before[index]!;
      if (owned[index]) style.setProperty(key, value, priority);
    }
    if (
      !style.length &&
      originalAttribute === null &&
      current !== '' &&
      owned.some(Boolean)
    )
      element.removeAttribute('style');
  };
}

const styleChange: PluginApi['styleChange'] = {
  validate: isStyle,
  describe: (change) => describe('Style', change),
  properties: ({ value }) =>
    [...declarations(value).keys()].map((key) => 'style:' + key),
  apply({ element, value }, properties) {
    if (!isStyle(value)) return noop;
    const entries = [...declarations(value)].filter(([key]) =>
      properties.has('style:' + key),
    );
    return writeStyles(element, entries);
  },
};

const ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'class',
  'dir',
  'height',
  'href',
  'lang',
  'placeholder',
  'src',
  'title',
  'width',
]);

type Attribute = { readonly name: string; readonly value: string | null };

function safeUrl(value: string) {
  try {
    return ['http:', 'https:'].includes(
      new URL(value, document.baseURI).protocol,
    );
  } catch {
    return false;
  }
}

function isAttribute(value: Json): value is Attribute {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('name' in value)
  )
    return false;
  const { name, value: content } = value;
  return (
    typeof name === 'string' &&
    ATTRIBUTES.has(name) &&
    (content === null ||
      (isText(content) &&
        ((name !== 'href' && name !== 'src') || safeUrl(content))))
  );
}

function setAttribute(element: Element, name: string, value: string | null) {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function writeAttribute(element: Element, name: string, value: string | null) {
  const before = element.getAttribute(name);
  if (before === value) return noop;
  return ownedWrite(
    element,
    { attributeFilter: [name] },
    () => {
      setAttribute(element, name, value);
    },
    () => setAttribute(element, name, before),
  );
}

const attributeChange: PluginApi['attributeChange'] = {
  validate: isAttribute,
  describe: (change) => describe(change.value.name, change),
  properties: ({ value }) => ['attribute:' + value.name],
  apply({ element, value }) {
    if (!isAttribute(value)) return noop;
    if (
      value.name === 'src' &&
      !element.matches('img, audio, video, source, track')
    )
      return noop;
    if (value.name === 'href' && !element.matches('a, area')) return noop;
    return writeAttribute(element, value.name, value.value);
  },
};

const INLINE = new Set([
  'b',
  'br',
  'code',
  'em',
  'i',
  'mark',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'u',
]);

function inertMarkup(doc: Document, html: string) {
  const template = doc.createElement('template');
  template.innerHTML = html;
  for (const node of template.content.querySelectorAll('*')) {
    if (
      node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      !INLINE.has(node.localName)
    )
      node.remove();
    else
      for (const name of node.getAttributeNames()) node.removeAttribute(name);
  }
  return template;
}

const htmlChange: PluginApi['htmlChange'] = {
  validate: isText,
  describe: (change) => describe('HTML', change),
  properties: () => ['children'],
  apply({ element, value }) {
    // Even text inserted in a raw-text element can be active.
    if (
      !isText(value) ||
      element.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      element.matches(
        'script, style, iframe, object, embed, template, noscript, xmp, plaintext, textarea, title',
      )
    )
      return noop;
    const nodes = [...element.childNodes];
    const markup = inertMarkup(element.ownerDocument, value);
    const native = (element as Element & { setHTML?(html: string): void })
      .setHTML;
    return ownedWrite(
      element,
      { childList: true, subtree: true, attributes: true, characterData: true },
      () => {
        if (native) native.call(element, markup.innerHTML);
        else element.replaceChildren(markup.content);
      },
      () => element.replaceChildren(...nodes),
      (record) => record.type !== 'attributes' || record.target !== element,
    );
  },
};

const removeChange: PluginApi['removeChange'] = {
  validate: (value): value is boolean => value === true,
  describe: (change) => describe('Remove', change),
  properties: () => ['attribute:hidden', 'style:display'],
  apply({ element, value }, properties) {
    if (value !== true) return noop;
    const attribute = properties.has('attribute:hidden')
      ? writeAttribute(element, 'hidden', 'hidden')
      : noop;
    const style = properties.has('style:display')
      ? writeStyles(element, [['display', 'none', 'important']])
      : noop;
    return () => {
      style();
      attribute();
    };
  },
};

export const pluginApi: PluginApi = {
  textChange,
  styleChange,
  attributeChange,
  htmlChange,
  removeChange,
  textLimit: LIMITS.text,
};

export const builtInChanges: Readonly<Record<string, ChangeType>> = {
  text: textChange,
  style: styleChange,
  attribute: attributeChange,
  html: htmlChange,
  remove: removeChange,
};
