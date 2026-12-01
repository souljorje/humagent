import type { OwnerBootstrap } from '@/protocol';
import type { Context } from '@/session';

export function pageRoute({ page, revision }: OwnerBootstrap) {
  const upstream = /^https?:\/\//.test(page) ? new URL(page) : undefined;
  const address = () =>
    upstream
      ? upstream.origin + location.href.slice(location.origin.length)
      : page;

  return {
    address,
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
