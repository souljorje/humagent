import { timingSafeEqual } from 'node:crypto';

import {
  OWNER_KEY_HEADER,
  WATCH_KEY_PREFIX,
  WATCH_PROTOCOL,
  WEBSOCKET_PROTOCOL_HEADER,
} from '@humagent/contracts/wire';
import type { Actor, Owner } from '@humagent/core/authorization';
import { ensure } from '@humagent/core/errors';

export const INVALID_ORIGIN = 'Invalid origin';
const UNAUTHORIZED = 'Unauthorized';

function equal(a: string | null, b: string) {
  return (
    a !== null &&
    Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}

type Access =
  | { role: 'agent'; token: string }
  | { role: 'owner'; artifact: string; key: string };

export function authenticate(
  request: Request,
  origin: string,
  access: Access,
): Actor {
  const from = request.headers.get('origin');
  ensure(from === null || from === origin, INVALID_ORIGIN, 'FORBIDDEN');
  const authorized =
    access.role === 'agent'
      ? equal(request.headers.get('authorization'), `Bearer ${access.token}`)
      : equal(request.headers.get(OWNER_KEY_HEADER), access.key);
  ensure(authorized, UNAUTHORIZED, 'UNAUTHORIZED');
  return access.role === 'agent'
    ? { role: 'agent' }
    : { role: 'owner', artifact: access.artifact, key: access.key };
}

export function authenticateWatch(
  request: Request,
  origin: string,
  key: string,
  artifact: string,
): Owner {
  ensure(request.headers.get('origin') === origin, INVALID_ORIGIN, 'FORBIDDEN');
  const [protocol, credential, ...rest] =
    request.headers
      .get(WEBSOCKET_PROTOCOL_HEADER)
      ?.split(',')
      .map((value) => value.trim()) ?? [];
  ensure(
    protocol === WATCH_PROTOCOL &&
      !rest.length &&
      equal(credential ?? null, WATCH_KEY_PREFIX + key),
    UNAUTHORIZED,
    'UNAUTHORIZED',
  );
  return { role: 'owner', artifact, key };
}
