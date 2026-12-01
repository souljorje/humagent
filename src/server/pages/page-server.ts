import { type IncomingMessage, STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';

import { createNodeWebSocket } from '@hono/node-ws';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';

import {
  LIVE_HEARTBEAT_MS,
  LIVE_PATH,
  type LiveMessage,
  OPEN_PATH,
  type OwnerSnapshot,
} from '@/protocol';
import { ASSET_PREFIX, type Assets, noStore } from '@/server/assets';
import { authorizeLive } from '@/server/bridge/access';
import { fail, notFound } from '@/server/bridge/http';
import { closeListener, type Env, listen } from '@/server/listener';
import { checkEntryPath, isReserved, requestPath } from '@/server/paths';
import { version } from '@/server/version';
import { ensure, Failure } from '@/shared/validate';

import { JOIN_POLICY, joinDocument } from './documents';
import type { PageSource } from './sources';

const HEARTBEAT = JSON.stringify({ event: 'heartbeat' } satisfies LiveMessage);

const snapshotMessage = (view: OwnerSnapshot) =>
  JSON.stringify({
    event: 'snapshot',
    serverVersion: version,
    ...view,
  } satisfies LiveMessage);

type Upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

function routeUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  origin: string,
  owner: Upgrade,
  upgrade: PageSource['upgrade'],
  appSockets: Set<Duplex>,
) {
  socket.on('error', () => socket.destroy());
  try {
    const { route, decoded } = requestPath(req, origin);
    ensure(
      req.method === 'GET' &&
        req.headers.upgrade?.toLowerCase() === 'websocket',
      'Expected a WebSocket upgrade',
    );
    if (route === LIVE_PATH) {
      owner(req, socket, head);
      return;
    }
    if (isReserved(decoded) || !upgrade) notFound();
    upgrade(route, origin, req, socket, head);
    appSockets.add(socket);
    socket.once('close', () => appSockets.delete(socket));
  } catch (error) {
    const status = error instanceof Failure ? error.status : 500;
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  }
}

function broadcast(sockets: ReadonlySet<WSContext>, value: string) {
  for (const socket of sockets) if (socket.readyState === 1) socket.send(value);
}

export interface PageServer {
  readonly origin: string;
  viewing(): boolean;
  publish(snapshot: OwnerSnapshot): void;
  close(): Promise<void>;
}

export async function startPageServer(
  { entryPath, fallback, upgrade }: PageSource,
  key: string,
  { assets, join }: Assets,
  snapshot: () => OwnerSnapshot | undefined,
  register: (app: Hono<Env>, origin: () => string) => void,
  port = 0,
): Promise<PageServer> {
  let origin = '';
  let closing: Promise<void> | undefined;
  const app = new Hono<Env>().onError(fail).notFound(notFound);
  register(app, () => origin);

  const sockets = new Set<WSContext>();
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({
    app,
  });
  app.get(
    LIVE_PATH,
    async (c, next) => {
      ensure(
        c.req.header('upgrade')?.toLowerCase() === 'websocket',
        'Expected a WebSocket upgrade',
        'UPGRADE_REQUIRED',
        426,
      );
      authorizeLive(c.req.raw, origin, key);
      await next();
    },
    upgradeWebSocket(() => ({
      onOpen(_, socket) {
        if (closing) {
          socket.close(1001);
          return;
        }
        const value = snapshot();
        if (!value) {
          socket.close(1008);
          return;
        }
        sockets.add(socket);
        socket.send(snapshotMessage(value));
      },
      onClose: (_, socket) => {
        sockets.delete(socket);
      },
      onError: (_, socket) => {
        sockets.delete(socket);
      },
    })),
  );
  app.get(OPEN_PATH, ({ req }) => {
    const page = req.query('page');
    const sourcePath = page === undefined ? entryPath : checkEntryPath(page);
    return new Response(joinDocument(sourcePath, join), {
      headers: noStore('text/html; charset=utf-8', {
        'content-security-policy': JOIN_POLICY,
        'referrer-policy': 'no-referrer',
      }),
    });
  });
  app.get(`${ASSET_PREFIX}*`, ({ req }) => {
    const asset = assets.get(req.path);
    if (!asset) notFound();
    return new Response(asset.bytes, { headers: noStore(asset.type) });
  });
  // Try the last port first, so that an open tab keeps its origin.
  const listener = await listen(app, port, fallback).catch((error: unknown) => {
    if (!port) throw error;
    return listen(app, 0, fallback);
  });
  origin = listener.origin;
  const { server } = listener;
  const appSockets = new Set<Duplex>();
  // The adapter would reject app upgrades if both handlers received them.
  injectWebSocket(server);
  const owner = server.listeners('upgrade')[0] as Upgrade;
  server.off('upgrade', owner);
  server.on('upgrade', (req, socket, head) => {
    if (closing) socket.destroy();
    else routeUpgrade(req, socket, head, origin, owner, upgrade, appSockets);
  });
  const beat = setInterval(
    () => broadcast(sockets, HEARTBEAT),
    LIVE_HEARTBEAT_MS,
  );
  beat.unref();

  return {
    origin,
    viewing: () =>
      Array.from(sockets).some((socket) => socket.readyState === 1),
    publish: (view) => broadcast(sockets, snapshotMessage(view)),
    close() {
      if (closing) return closing;
      clearInterval(beat);
      for (const socket of appSockets) socket.destroy();
      for (const socket of wss.clients) socket.close(1001);
      const timeout = setTimeout(() => {
        for (const socket of wss.clients) socket.terminate();
        server.closeAllConnections();
      }, 500);
      timeout.unref();
      closing = closeListener(server).finally(() => clearTimeout(timeout));
      return closing;
    },
  };
}
