import type { OwnerBootstrap } from '@/protocol';
import type { Context } from '@/session';

/** A fragment names a page only in a hash route. */
function isHashRoute(hash: string) {
  return hash.startsWith('#/') || hash.startsWith('#!');
}

export function pageRoute({ page, revision }: OwnerBootstrap) {
  const upstream = /^https?:\/\//.test(page) ? new URL(page) : undefined;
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
      if (!upstream) return;
      if (window.navigation) {
        window.navigation.addEventListener('currententrychange', update);
        return;
      }
      for (const method of ['pushState', 'replaceState'] as const) {
        const navigate = history[method];
        history[method] = function (...args) {
          navigate.apply(this, args);
          update();
        };
      }
      window.addEventListener('popstate', update);
      window.addEventListener('hashchange', update);
    },
  };
}

export type PageRoute = ReturnType<typeof pageRoute>;
