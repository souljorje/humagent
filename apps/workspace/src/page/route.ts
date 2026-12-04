import type { Context } from '@humagent/contracts/schemas';
import type { OwnerBootstrap } from '@humagent/contracts/wire';

/** A fragment names a page only in a hash route. */
function isHashRoute(hash: string) {
  return hash.startsWith('#/') || hash.startsWith('#!');
}

/** Observe history API calls and queued fragment transitions. */
function watchHistory(
  sync: () => void,
  hashChange: (event: HashChangeEvent) => void,
) {
  if (window.navigation) {
    window.navigation.addEventListener('currententrychange', sync);
    return;
  }
  for (const method of ['pushState', 'replaceState'] as const) {
    const navigate = history[method];
    history[method] = function (...args) {
      navigate.apply(this, args);
      sync();
    };
  }
  window.addEventListener('hashchange', hashChange);
}

export function pageRoute({ page, revision }: OwnerBootstrap) {
  const upstream = /^https?:\/\//.test(page) ? new URL(page) : undefined;
  const listeners = new Set<(page: string, hashChangeAt?: number) => void>();
  const address = (href = location.href) => {
    if (!upstream) return page;
    const path = href.slice(location.origin.length);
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
  if (upstream)
    watchHistory(sync, (event) => {
      sync();
      // A queued event can show a route that the page has already left.
      const destination = address(event.newURL);
      if (event.isTrusted && destination !== address(event.oldURL))
        for (const listener of listeners)
          listener(destination, event.timeStamp);
    });

  return {
    address,
    sync,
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
    watch(update: (page: string, hashChangeAt?: number) => void) {
      listeners.add(update);
      return () => {
        listeners.delete(update);
      };
    },
  };
}

export type PageRoute = ReturnType<typeof pageRoute>;
