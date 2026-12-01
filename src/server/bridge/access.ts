import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import {
  LIVE_KEY_PREFIX,
  LIVE_PROTOCOL,
  OWNER_KEY_HEADER,
  RESERVED_PATH,
} from '@/protocol';
import { ensure, Failure } from '@/shared/validate';

function equal(a: string | null, b: string) {
  return (
    a !== null &&
    Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}

export type Access =
  | { role: 'agent'; token: string }
  | { role: 'owner'; session: string; key: string };

export function authorize(request: Request, origin: string, access: Access) {
  const from = request.headers.get('origin');
  ensure(from === null || from === origin, 'Invalid origin', 'FORBIDDEN', 403);
  const authorized =
    access.role === 'agent'
      ? equal(request.headers.get('authorization'), `Bearer ${access.token}`)
      : equal(request.headers.get(OWNER_KEY_HEADER), access.key);
  ensure(authorized, 'Unauthorized', 'UNAUTHORIZED', 401);
}

export function authorizeLive(request: Request, origin: string, key: string) {
  ensure(
    request.headers.get('origin') === origin,
    'Invalid origin',
    'FORBIDDEN',
    403,
  );
  const [protocol, credential, ...rest] =
    request.headers
      .get('sec-websocket-protocol')
      ?.split(',')
      .map((value) => value.trim()) ?? [];
  ensure(
    protocol === LIVE_PROTOCOL &&
      !rest.length &&
      equal(credential ?? null, LIVE_KEY_PREFIX + key),
    'Unauthorized',
    'UNAUTHORIZED',
    401,
  );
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

export function parsePath(route: string): RequestPath {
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
      !Array.from(decoded).some((char) => char < ' ' || char === '\x7f') &&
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
