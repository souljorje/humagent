import { createNodeWebSocket } from '@hono/node-ws';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import {
  LIVE_HEARTBEAT_MS,
  LIVE_PATH,
  OPEN_PATH,
  RESERVED_PATH,
  type LiveMessage,
  type OwnerSnapshot,
} from '@/protocol';
import type { Session } from '@/session';
import { ensure } from '@/shared/validate';
import { ASSET_PREFIX, noStore, type Assets } from '@/server/assets';
import { authorizeLive, requestPath } from '@/server/bridge/access';
import { fail, notFound } from '@/server/bridge/http';
import { closeListener, listen, type Env } from '@/server/listener';
import { joinDocument, JOIN_POLICY } from './documents';
import { serveFile, sourcePath } from './files';

const HEARTBEAT = JSON.stringify({ event: 'heartbeat' } satisfies LiveMessage);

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
  source: Session['source'],
  key: string,
  { assets, page, join }: Assets,
  snapshot: () => OwnerSnapshot | undefined,
  register: (app: Hono<Env>, origin: () => string) => void,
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
      // The WebSocket adapter builds a URL before routing. Use the incoming target.
      ensure(
        c.req.header('upgrade')?.toLowerCase() === 'websocket',
        'Expected a WebSocket upgrade',
        'UPGRADE_REQUIRED',
        426,
      );
      ensure(
        requestPath(c.env.incoming, origin) === LIVE_PATH,
        'Invalid live path',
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
        socket.send(
          JSON.stringify({ event: 'snapshot', ...value } satisfies LiveMessage),
        );
      },
      onClose: (_, socket) => {
        sockets.delete(socket);
      },
      onError: (_, socket) => {
        sockets.delete(socket);
      },
    })),
  );
  app.get(
    OPEN_PATH,
    () =>
      new Response(joinDocument(sourcePath(source), join), {
        headers: noStore('text/html; charset=utf-8', {
          'content-security-policy': JOIN_POLICY,
          'referrer-policy': 'no-referrer',
        }),
      }),
  );
  app.get(`${ASSET_PREFIX}*`, ({ req }) => {
    const asset = assets.get(req.path);
    if (!asset) notFound();
    return new Response(asset.bytes, { headers: noStore(asset.type) });
  });
  app.on(['GET', 'HEAD'], '*', (c) => {
    const raw = requestPath(c.env.incoming, origin);
    const decoded = decodeURIComponent(raw);
    if (decoded === RESERVED_PATH || decoded.startsWith(RESERVED_PATH + '/'))
      notFound();
    return serveFile(
      c.env.incoming.method === 'HEAD',
      c.req.header('sec-fetch-dest'),
      raw,
      source,
      origin,
      page,
    );
  });

  const listener = await listen(app);
  origin = listener.origin;
  const { server } = listener;
  injectWebSocket(server);
  const beat = setInterval(
    () => broadcast(sockets, HEARTBEAT),
    LIVE_HEARTBEAT_MS,
  );
  beat.unref();

  return {
    origin,
    viewing: () =>
      Array.from(sockets).some((socket) => socket.readyState === 1),
    publish: (view) =>
      broadcast(
        sockets,
        JSON.stringify({ event: 'snapshot', ...view } satisfies LiveMessage),
      ),
    close() {
      if (closing) return closing;
      clearInterval(beat);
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
