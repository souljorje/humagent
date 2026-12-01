import { checkEntryPath } from '@/server/bridge/access';
import { ensure } from '@/shared/validate';

const LOOPBACK =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?=[/?#]|$)/i;

/** The loopback rule: HTTP only, no credentials, and `127.0.0.1` for each loopback name. */
export function appUrl(value: string): URL {
  const authority = LOOPBACK.exec(value)?.[0];
  const url = URL.parse(value);
  ensure(
    authority &&
      url &&
      !Array.from(value).some((char) => char < ' ' || char === '\x7f'),
    'Specify an HTTP localhost or 127.0.0.1 address without credentials',
  );
  const route = value.slice(authority.length).split('#')[0]!;
  checkEntryPath(route.startsWith('/') ? route : '/' + route);
  url.hostname = '127.0.0.1';
  url.hash = '';
  return url;
}

/** Apply the loopback rule. Return nothing when the value breaks it. */
export function tryAppUrl(value: string): URL | undefined {
  try {
    return appUrl(value);
  } catch {
    return undefined;
  }
}

/** The path and the query of a URL source. The session opens this entry page. */
export function appEntry(value: string) {
  const url = appUrl(value);
  return url.pathname + url.search;
}

/** The session identity of a URL source is its origin. */
export const appOrigin = (value: string) => appUrl(value).origin + '/';
