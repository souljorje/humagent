import { checkEntryPath } from '@/server/paths';
import { ensure } from '@/shared/validate';

const LOOPBACK =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?=[/?#]|$)/i;

/** The loopback rule: HTTP only, no credentials, and an allowed entry path. */
function loopbackUrl(value: string): URL {
  const authority = LOOPBACK.exec(value)?.[0];
  const url = URL.parse(value);
  ensure(
    authority &&
      url &&
      !Array.from(value).some((char) => char < ' ' || char === '\x7f'),
    'Specify an HTTP address on localhost, 127.0.0.1, or [::1] without credentials',
  );
  const route = value.slice(authority.length).split('#')[0]!;
  checkEntryPath(route.startsWith('/') ? route : '/' + route);
  url.hash = '';
  return url;
}

/** Apply the loopback rule, with `127.0.0.1` for each loopback name. */
export function appUrl(value: string): URL {
  const url = loopbackUrl(value);
  url.hostname = '127.0.0.1';
  return url;
}

/** The loopback name and port of a URL source. The app receives it as `Host`. */
export const appHost = (value: string) => loopbackUrl(value).host;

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
