import type { Context } from '@humagent/contracts/schemas';
import type { OwnerBootstrap } from '@humagent/contracts/wire';

/** A fragment names a page only in a hash route. */
function isHashRoute(hash: string) {
  return hash.startsWith('#/') || hash.startsWith('#!');
}

export function pageRoute({ page, revision }: OwnerBootstrap) {
  const upstream = /^https?:\/\//.test(page) ? new URL(page) : undefined;
  const listeners = new Set<(page: string) => void>();
  const address = () => {
    if (!upstream) return page;
    const path = location.href.slice(location.origin.length);
    const fragment = path.indexOf('#');
    return (
      upstream.origin +
      (fragment < 0 || isHashRoute(path.slice(fragment))
        ? path
        : path.slice(0, fragment))
    );
  };
  let current = address();
  const sync = () => {
    const destination = address();
    if (current === destination) return;
    current = destination;
    for (const listener of listeners) listener(destination);
  };
  if (upstream) window.navigation.addEventListener('currententrychange', sync);

  return {
    address,
    /** The revision of the source that the page loaded. */
    revision,
    /** A file source has a revision that proves element positions. */
    file: !upstream,
    context(): Context {
      return {
        page: address(),
        revision,
        title: document.title,
        viewport: {
          width: innerWidth,
          height: innerHeight,
          pixelRatio: devicePixelRatio,
        },
      };
    },
    watch(update: (page: string) => void) {
      listeners.add(update);
      return () => {
        listeners.delete(update);
      };
    },
  };
}

export type PageRoute = ReturnType<typeof pageRoute>;
