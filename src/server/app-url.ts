import { checkEntryPath } from '@/server/paths';
import { ensure } from '@/shared/validate';

const LOOPBACK =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?=[/?#]|$)/i;

/** Apply the loopback rule and retain the host configured for the app. */
function parseAppUrl(value: string) {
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
  const host = url.host;
  url.hash = '';
  url.hostname = '127.0.0.1';
  return { url, host };
}

/** Apply the loopback rule, with `127.0.0.1` for each loopback name. */
export const appUrl = (value: string) => parseAppUrl(value).url;

/** Apply the loopback rule. Return nothing when the value breaks it. */
export function tryAppUrl(value: string): URL | undefined {
  try {
    return appUrl(value);
  } catch {
    return undefined;
  }
}

/** Read the session source, entry path, and configured Host from one URL. */
export function appTarget(value: string) {
  const { url, host } = parseAppUrl(value);
  return {
    host,
    entry: url.pathname + url.search,
    source: url.origin + '/',
  };
}

/** The session identity of a URL source is its origin. */
export const appOrigin = (value: string) => appUrl(value).origin + '/';
