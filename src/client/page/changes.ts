import type { ChangeInput, ChangeValues, Json, PluginApi } from '@/plugin-api';
import { LIMITS } from '@/shared/limits';
import { fields } from '../forms/fields';

const noop = () => {};

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= LIMITS.text;
}

function describe(label: string, { value, oldValue }: ChangeValues) {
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

const textChange: PluginApi['changes']['text'] = {
  validate: isText,
  describe: (change) => describe('Text', change),
  prepare({ api, textNode, textNodeIndex, value }) {
    if (!textNode) return;
    const key = api.keys.text(textNodeIndex ?? 0);
    return {
      keys: [key],
      apply(winners) {
        if (!winners.has(key) || textNode.data === value) return noop;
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

interface OwnedStyle {
  readonly name: string;
  readonly before: ReturnType<typeof readStyle>;
  preview: ReturnType<typeof readStyle>;
  owned: boolean;
}

function retireStyleWrites(
  owned: readonly OwnedStyle[],
  records: readonly MutationRecord[],
  current: string | null,
  parser: CSSStyleDeclaration,
) {
  for (const [index, record] of records.entries()) {
    if (!owned.some((property) => property.owned)) return;
    const next = records[index + 1];
    const after = next ? next.oldValue : current;
    // A reported same-value write takes ownership. Chromium can omit it.
    parser.cssText = after ?? '';
    for (const property of owned)
      property.owned &&=
        record.oldValue !== after &&
        matchingStyle(parser, property.name, property.preview);
  }
}

function writeStyles(element: Element, entries: readonly StyleEntry[]) {
  const style = styleOf(element);
  if (!style || !entries.length) return noop;
  const originalAttribute = element.getAttribute('style');
  const owned = entries.map(([name]): OwnedStyle => {
    const before = readStyle(style, name);
    return { name, before, preview: before, owned: true };
  });
  for (const [name, value, priority] of entries)
    style.setProperty(name, value, priority);
  for (const property of owned)
    property.preview = readStyle(style, property.name);
  const untrack = trackStyleReplacement(style, () => {
    for (const property of owned) property.owned = false;
  });
  const parser = document.createElement('div').style;
  const process = (records: readonly MutationRecord[]) =>
    retireStyleWrites(owned, records, element.getAttribute('style'), parser);
  const observer = new MutationObserver(process);
  observer.observe(element, {
    attributeFilter: ['style'],
    attributeOldValue: true,
  });
  return () => {
    process(observer.takeRecords());
    const current = element.getAttribute('style');
    observer.disconnect();
    untrack();
    for (const property of owned)
      property.owned &&= matchingStyle(style, property.name, property.preview);
    for (const {
      name,
      before: [value, priority],
      owned: restore,
    } of owned)
      if (restore) style.setProperty(name, value, priority);
    if (
      !style.length &&
      originalAttribute === null &&
      current !== '' &&
      owned.some((item) => item.owned)
    )
      element.removeAttribute('style');
  };
}

const styleChange: PluginApi['changes']['style'] = {
  validate: isStyle,
  describe: (change) => describe('Style', change),
  prepare({ api, element, value }) {
    const entries = [...declarations(value)].map(([name, declaration]) => ({
      key: api.keys.style(name),
      name,
      declaration,
    }));
    return {
      keys: entries.map(({ key }) => key),
      apply: (winners) =>
        writeStyles(
          element,
          entries.flatMap(({ key, name, declaration }) =>
            winners.has(key) ? [[name, declaration]] : [],
          ),
        ),
    };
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

const attributeChange: PluginApi['changes']['attribute'] = {
  validate: isAttribute,
  describe: (change) => describe(change.value.name, change),
  prepare({ api, element, value: { name, value } }) {
    const key = api.keys.attribute(name);
    return {
      keys: [key],
      apply(winners) {
        if (!winners.has(key)) return noop;
        if (
          name === 'src' &&
          !element.matches('img, audio, video, source, track')
        )
          return noop;
        if (name === 'href' && !element.matches('a, area')) return noop;
        return writeAttribute(element, name, value);
      },
    };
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

const htmlChange: PluginApi['changes']['html'] = {
  validate: isText,
  describe: (change) => describe('HTML', change),
  prepare({ api, element, value }) {
    const key = api.keys.children;
    return {
      keys: [key],
      apply(winners) {
        // Even text inserted in a raw-text element can be active.
        if (
          !winners.has(key) ||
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
          {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          },
          () => {
            if (native) native.call(element, markup.innerHTML);
            else element.replaceChildren(markup.content);
          },
          () => element.replaceChildren(...nodes),
          (record) => record.type !== 'attributes' || record.target !== element,
        );
      },
    };
  },
};

const removeChange: PluginApi['changes']['remove'] = {
  validate: (value): value is boolean => value === true,
  describe: (change) => describe('Remove', change),
  prepare({ api, element }) {
    const hidden = api.keys.attribute('hidden');
    const display = api.keys.style('display');
    return {
      keys: [hidden, display],
      apply(winners) {
        const attribute = winners.has(hidden)
          ? writeAttribute(element, 'hidden', 'hidden')
          : noop;
        const style = winners.has(display)
          ? writeStyles(element, [['display', 'none', 'important']])
          : noop;
        return () => {
          style();
          attribute();
        };
      },
    };
  },
};

export function changeInput({
  id,
  type,
  target,
  value,
  oldValue,
}: ChangeInput): ChangeInput {
  return {
    id,
    type,
    target,
    value,
    ...(oldValue === undefined ? {} : { oldValue }),
  };
}

export const pluginApi: PluginApi = {
  fields,
  changes: {
    text: textChange,
    style: styleChange,
    attribute: attributeChange,
    html: htmlChange,
    remove: removeChange,
  },
  keys: {
    children: 'children',
    text: (index) => `text:${index}`,
    style: (name) => `style:${name}`,
    attribute: (name) => `attribute:${name}`,
  },
  validateText: isText,
};
