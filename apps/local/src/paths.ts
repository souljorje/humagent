/** Request paths and the checks that each layer of the server shares. */
import type { IncomingMessage } from 'node:http';

import { RESERVED_PATH } from '@humagent/contracts/wire';
import { ensure, Failure } from '@humagent/server/validation';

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
    403,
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
  try {
    return { route, decoded: decodeURIComponent(raw) };
  } catch {
    throw new Failure(400, 'INVALID_PATH', 'Invalid URL encoding');
  }
}

/** Refuse segments that could leave a served directory. The app proxy skips this check. */
export function checkSegments({ route, decoded }: RequestPath) {
  ensure(
    !/%(?:2f|5c)/i.test(route.split('?')[0]!) &&
      !decoded.includes('\\') &&
      !hasControlCharacter(decoded) &&
      !decoded.split('/').some((part) => part === '.' || part === '..'),
    'Invalid path segment',
    'FORBIDDEN',
    403,
  );
}

export const isReserved = (path: string) =>
  path === RESERVED_PATH || path.startsWith(RESERVED_PATH + '/');

/** Check a path that the app proxy may open. The fixed host and port confine it. */
export function checkEntryPath(route: string) {
  const { decoded } = parsePath(route);
  ensure(!isReserved(decoded), 'This path is reserved', 'FORBIDDEN', 403);
  return route;
}

export interface RequestPath {
  readonly route: string;
  readonly decoded: string;
}
