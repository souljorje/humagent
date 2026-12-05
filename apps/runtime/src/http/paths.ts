/** Request paths and the checks that each layer of the server shares. */
import type { IncomingMessage } from 'node:http';

import { RESERVED_PATH } from '@humagent/contracts/wire';
import { ensure, OperationError } from '@humagent/core/errors';
import { attempt } from '@humagent/shared';

export function hasControlCharacter(value: string) {
  for (const char of value) if (char < ' ' || char === '\x7f') return true;
  return false;
}

/** Check the original target before the adapter or URL parser normalizes it. */
export function requestPath(req: IncomingMessage, origin: string): RequestPath {
  ensure(
    req.headers.host === new URL(origin).host,
    'Invalid host',
    'FORBIDDEN',
  );
  return parsePath(req.url ?? '');
}

function parsePath(route: string): RequestPath {
  const raw = route.split('?')[0]!;
  ensure(
    raw.startsWith('/') && !raw.startsWith('//') && !route.includes('#'),
    'Expected an absolute path',
    'INVALID_PATH',
  );
  const [error, decoded] = attempt(() => decodeURIComponent(raw));
  if (error) throw new OperationError('INVALID_PATH', 'Invalid URL encoding');
  return { route, decoded };
}

/** Refuse segments that could leave a served directory. The app proxy skips this check. */
export function ensureSafeSegments({ route, decoded }: RequestPath) {
  ensure(
    !/%(?:2f|5c)/i.test(route.split('?')[0]!) &&
      !decoded.includes('\\') &&
      !hasControlCharacter(decoded) &&
      !decoded.split('/').some((part) => part === '.' || part === '..'),
    'Invalid path segment',
    'FORBIDDEN',
  );
}

export const isReserved = (path: string) =>
  path === RESERVED_PATH || path.startsWith(RESERVED_PATH + '/');

/** Check an app entry before the browser opens it on the session origin. */
export function requireEntryPath(route: string) {
  const fragmentStart = route.indexOf('#');
  const { decoded } = parsePath(
    fragmentStart === -1 ? route : route.slice(0, fragmentStart),
  );
  ensure(!isReserved(decoded), 'This path is reserved', 'FORBIDDEN');
  if (fragmentStart !== -1) {
    const fragment = route.slice(fragmentStart + 1);
    // Check escape bytes without decoding the fragment as UTF-8.
    ensure(
      !hasControlCharacter(fragment) &&
        !/%(?![\da-f]{2})/i.test(fragment) &&
        !/%(?:[01][\da-f]|7f)/i.test(fragment),
      'Invalid URL fragment',
      'INVALID_PATH',
    );
  }
  return route;
}

export interface RequestPath {
  readonly route: string;
  readonly decoded: string;
}
