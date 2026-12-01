import type { OwnerBootstrap } from '@/protocol';
import type { Context } from '@/session';

/** A fragment names a page only in a hash route. */
function isHashRoute(hash: string) {
  return hash.startsWith('#/') || hash.startsWith('#!');
}

/** Call `notify` after each same-document navigation. */
function watchHistory(notify: () => void) {
  if (window.navigation) {
    window.navigation.addEventListener('currententrychange', notify);
    return;
  }
  for (const method of ['pushState', 'replaceState'] as const) {
    const navigate = history[method];
    history[method] = function (...args) {
      navigate.apply(this, args);
      notify();
    };
  }
  window.addEventListener('popstate', notify);
  window.addEventListener('hashchange', notify);
}

export function pageRoute({ page, revision }: OwnerBootstrap) {
  const upstream = /^https?:\/\//.test(page) ? new URL(page) : undefined;
  const listeners = new Set<() => void>();
  if (upstream)
    watchHistory(() => {
      for (const listener of listeners) listener();
    });
  const address = () => {
    if (!upstream) return page;
    const path = location.href.slice(location.origin.length);
    const fragment = path.indexOf('#');
    return (
      upstream.origin +
      (fragment < 0 || isHashRoute(location.hash)
        ? path
        : path.slice(0, fragment))
    );
  };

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
        viewport: { width: innerWidth, height: innerHeight },
      };
    },
    watch(update: () => void) {
      listeners.add(update);
      return () => {
        listeners.delete(update);
      };
    },
  };
}

export type PageRoute = ReturnType<typeof pageRoute>;
