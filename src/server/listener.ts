import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { getRequestListener, RequestError } from '@hono/node-server';
import type { Hono } from 'hono';

import { Failure } from '@/shared/validate';

import { type RequestPath, requestPath } from './bridge/access';
import { fail } from './bridge/http';

export interface Env {
  Bindings: { incoming: IncomingMessage; path?: RequestPath };
}

async function respond(
  handle: ReturnType<typeof getRequestListener>,
  paths: WeakMap<IncomingMessage, RequestPath>,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  try {
    paths.set(req, requestPath(req, origin));
  } catch (error) {
    const refusal = fail(error);
    res.writeHead(refusal.status, Object.fromEntries(refusal.headers));
    res.end(await refusal.text());
    return;
  }
  await handle(req, res);
}

export async function listen(app: Hono<Env>, port = 0) {
  let origin = '';
  const paths = new WeakMap<IncomingMessage, RequestPath>();
  const handle = getRequestListener(
    (request, env) => {
      const incoming = env.incoming as IncomingMessage;
      return app.fetch(request, { incoming, path: paths.get(incoming) });
    },
    {
      overrideGlobalObjects: false,
      errorHandler: (error) =>
        fail(
          error instanceof RequestError
            ? new Failure(400, 'INVALID_INPUT', 'Invalid HTTP request')
            : error,
        ),
    },
  );
  const server = http.createServer(
    (req, res) => void respond(handle, paths, origin, req, res),
  );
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
