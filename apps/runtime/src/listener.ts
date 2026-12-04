import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { getRequestListener, RequestError } from '@hono/node-server';
import { OperationError } from '@humagent/core/errors';
import type { Hono } from 'hono';

import { fail } from '#runtime/response';

import {
  checkSegments,
  isReserved,
  type RequestPath,
  requestPath,
} from './paths';
import { sendFailure } from './response';

export interface Env {
  Bindings: { incoming: IncomingMessage };
}

export type Fallback = (
  path: RequestPath,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse,
) => void | Promise<void>;

async function respond(
  handle: ReturnType<typeof getRequestListener>,
  fallback: Fallback | undefined,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  try {
    const target = requestPath(req, origin);
    if (fallback && !isReserved(target.decoded))
      return await fallback(target, origin, req, res);
    checkSegments(target);
  } catch (error) {
    sendFailure(res, error);
    return;
  }
  await handle(req, res);
}

export async function listen<E extends Env>(
  app: Hono<E>,
  port = 0,
  fallback?: Fallback,
) {
  let origin = '';
  const handle = getRequestListener(
    (request, env) => {
      const incoming = env.incoming as IncomingMessage;
      return app.fetch(request, { incoming });
    },
    {
      overrideGlobalObjects: false,
      errorHandler: (error) =>
        fail(
          error instanceof RequestError
            ? new OperationError('INVALID_INPUT', 'Invalid HTTP request')
            : error,
        ),
    },
  );
  const server = http.createServer((req, res) => {
    respond(handle, fallback, origin, req, res);
  });
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.once('error', reject);
  server.listen(port, '127.0.0.1', resolve);
  await promise;
  server.off('error', reject);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, origin };
}

export function closeListener(server: http.Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
