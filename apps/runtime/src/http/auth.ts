import { timingSafeEqual } from 'node:crypto';

import {
  OWNER_KEY_HEADER,
  WATCH_KEY_PREFIX,
  WATCH_PROTOCOL,
  WEBSOCKET_PROTOCOL_HEADER,
} from '@humagent/contracts/wire';
import type { Agent, Owner } from '@humagent/core/authorization';
import { ensure } from '@humagent/core/errors';

export const INVALID_ORIGIN = 'Invalid origin';
const UNAUTHORIZED = 'Unauthorized';

function isEqualSecret(a: string | null, b: string) {
  return (
    a !== null &&
    Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}

function ensureSameOrigin(request: Request, origin: string) {
  const from = request.headers.get('origin');
  ensure(from === null || from === origin, INVALID_ORIGIN, 'FORBIDDEN');
}

function ensureMatchingCredential(received: string | null, expected: string) {
  ensure(isEqualSecret(received, expected), UNAUTHORIZED, 'UNAUTHORIZED');
}

export function authenticateAgent(
  request: Request,
  origin: string,
  token: string,
): Agent {
  ensureSameOrigin(request, origin);
  ensureMatchingCredential(
    request.headers.get('authorization'),
    `Bearer ${token}`,
  );
  return { role: 'agent' };
}

export function authenticateOwner(
  request: Request,
  origin: string,
  artifact: string,
  key: string,
): Owner {
  ensureSameOrigin(request, origin);
  ensureMatchingCredential(request.headers.get(OWNER_KEY_HEADER), key);
  return { role: 'owner', artifact, key };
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
      isEqualSecret(credential ?? null, WATCH_KEY_PREFIX + key),
    UNAUTHORIZED,
    'UNAUTHORIZED',
  );
  return { role: 'owner', artifact, key };
}
