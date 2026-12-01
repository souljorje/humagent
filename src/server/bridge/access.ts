import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import { LIVE_KEY_PREFIX, LIVE_PROTOCOL, OWNER_KEY_HEADER } from '@/protocol';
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
  const raw = req.url?.split('?')[0] ?? '';
  ensure(
    raw.startsWith('/') && !raw.startsWith('//'),
    'Expected an absolute path',
    'INVALID_PATH',
  );
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new Failure(400, 'INVALID_PATH', 'Invalid URL encoding');
  }
  ensure(
    !/%(?:2f|5c)/i.test(raw) &&
      !decoded.includes('\\') &&
      !Array.from(decoded).some((char) => char < ' ' || char === '\x7f') &&
      !decoded.split('/').some((part) => part.startsWith('.')),
    'Hidden files and traversal are forbidden',
    'FORBIDDEN',
    403,
  );
  return { raw, decoded };
}

export interface RequestPath {
  readonly raw: string;
  readonly decoded: string;
}
