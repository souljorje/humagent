type Listener = (records: readonly MutationRecord[]) => void;

interface Watch {
  readonly node: Node;
  readonly subtree: boolean;
  readonly notify: Listener;
}

const listeners = new Set<Listener>();
const writes = new Set<Watch>();
let observer: MutationObserver | undefined;

function isUi(node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  return (
    !!element && !!Element.prototype.closest.call(element, '[data-humagent-ui]')
  );
}

function isSource(record: MutationRecord) {
  return (
    !isUi(record.target) &&
    (record.type !== 'childList' ||
      [...record.addedNodes, ...record.removedNodes].some(
        (node) => !isUi(node),
      ))
  );
}

function dispatch(records: readonly MutationRecord[]) {
  const source = records.filter(isSource);
  if (!source.length) return;
  for (const { node, subtree, notify } of writes) {
    const matches = source.filter(
      ({ target }) =>
        node === target ||
        (subtree && Node.prototype.contains.call(node, target)),
    );
    if (matches.length) notify(matches);
  }
  for (const listener of listeners) listener(source);
}

function pageObserver() {
  if (observer) return;
  observer = new MutationObserver(dispatch);
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeOldValue: true,
  });
}

/** Whether a changed node is, or contains, an element that matches the selector. */
export function containsMatch(node: Node, selector: string) {
  return (
    node instanceof Element &&
    (Element.prototype.matches.call(node, selector) ||
      !!Element.prototype.querySelector.call(node, selector))
  );
}

export function watchPage(notify: Listener) {
  pageObserver();
  listeners.add(notify);
}

export function trackWrite(node: Node, notify: Listener, subtree = false) {
  pageObserver();
  const watch = { node, subtree, notify };
  writes.add(watch);
  return () => writes.delete(watch);
}

export function readPageMutations() {
  if (observer) dispatch(observer.takeRecords());
}

/** Synchronous Humagent writes cannot transfer ownership to the page. */
export function writePage<T>(write: () => T) {
  // Deliver page changes first, so that the write discards only its own records.
  readPageMutations();
  try {
    return write();
  } finally {
    observer?.takeRecords();
  }
}
