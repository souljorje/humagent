import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getRequestListener, RequestError } from '@hono/node-server';
import type { Hono } from 'hono';
import { Failure } from '@/shared/validate';
import { requestPath } from './bridge/access';
import { fail } from './bridge/http';

export interface Env {
  Bindings: { incoming: IncomingMessage };
}

async function respond(
  handle: ReturnType<typeof getRequestListener>,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  try {
    requestPath(req, origin);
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
  const handle = getRequestListener(app.fetch, {
    overrideGlobalObjects: false,
    errorHandler: (error) =>
      fail(
        error instanceof RequestError
          ? new Failure(400, 'INVALID_INPUT', 'Invalid HTTP request')
          : error,
      ),
  });
  const server = http.createServer(
    (req, res) => void respond(handle, origin, req, res),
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
