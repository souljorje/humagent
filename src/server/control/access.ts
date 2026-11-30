import { timingSafeEqual } from 'node:crypto';

/** Credentials and origin checks for the control routes. */
import type { HonoRequest } from 'hono';
import { createMiddleware } from 'hono/factory';

import type { Runtime } from '@/server/runtime';
import { SESSION_HEADER } from '@/shared/api';
import { ensure, Failure } from '@/shared/validate';

const equal = (a: string | undefined, b: string) =>
  a !== undefined &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

const hasControl = (req: HonoRequest, token: string) =>
  equal(req.header('authorization'), `Bearer ${token}`);

export const checkOrigin = (runtime: Runtime) =>
  createMiddleware(async ({ req }, next) => {
    const from = req.header('origin');
    ensure(
      !from || from === runtime.origin,
      'Cross-origin control requests are forbidden',
      'FORBIDDEN',
      403,
    );
    await next();
  });

export function notFound(): never {
  throw new Failure(404, 'NOT_FOUND', 'Not found');
}

export function unknownOperation(): never {
  throw new Failure(404, 'NOT_FOUND', 'Unknown session operation');
}

export const controlOnly = ({ token }: Runtime) =>
  createMiddleware(async ({ req }, next) => {
    ensure(hasControl(req, token), 'Unauthorized', 'UNAUTHORIZED', 401);
    // Hono dispatches HEAD through GET.
    if (req.method === 'HEAD') notFound();
    await next();
  });

export const sessionAccess = ({ token, store }: Runtime, allowKey: boolean) =>
  createMiddleware(async ({ req }, next) => {
    const control = hasControl(req, token);
    let key: string | undefined;
    try {
      key = store.get(req.param('id')!).sessionKey;
    } catch (error) {
      // Without the control token, an unknown session looks like a wrong key.
      if (control || !(error instanceof Failure && error.code === 'NOT_FOUND'))
        throw error;
    }
    ensure(
      control || (key !== undefined && equal(req.header(SESSION_HEADER), key)),
      'Unauthorized',
      'UNAUTHORIZED',
      401,
    );
    ensure(
      control || allowKey,
      'This operation requires the control token',
      'UNAUTHORIZED',
      401,
    );
    if (req.method === 'HEAD') unknownOperation();
    await next();
  });
