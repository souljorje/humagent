import {
  type IncomingMessage,
  type Server,
  type ServerEventMap,
  STATUS_CODES,
} from 'node:http';
import type { Duplex } from 'node:stream';

import { createNodeWebSocket } from '@hono/node-ws';
import {
  LIVE_HEARTBEAT_MS,
  LIVE_PATH,
  type LiveMessage,
  type LiveSnapshot,
  OPEN_PATH,
  OWNER_POLICY_CLOSE,
} from '@humagent/contracts/wire';
import type { Owner } from '@humagent/core/authorization';
import { ensure } from '@humagent/core/errors';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';

import { ASSET_PREFIX, type Assets } from '#runtime/assets';
import { authenticateLive } from '#runtime/http/auth';
import { closeListener, type Env, listen } from '#runtime/http/listener';
import { checkEntryPath, isReserved, requestPath } from '#runtime/http/paths';
import {
  CONTENT_SECURITY_POLICY_HEADER,
  fail,
  failureStatus,
  HTML_UTF8,
  noStore,
  notFound,
} from '#runtime/http/response';
import { version } from '#runtime/version';

import { JOIN_POLICY, joinDocument } from './documents';
import type { PageSource } from './sources';

const HEARTBEAT = JSON.stringify({ event: 'heartbeat' } satisfies LiveMessage);
const EXPECTED_UPGRADE = 'Expected a WebSocket upgrade';

const snapshotMessage = (view: LiveSnapshot) =>
  JSON.stringify({
    event: 'snapshot',
    serverVersion: version,
    ...view,
  } satisfies LiveMessage);

const REVISION_POLL_MS = 1000;

/** A live socket's page. It hears of each change to the page's revision. */
interface Watch {
  readonly socket: WSContext;
  readonly page: string;
  readonly read: NonNullable<PageSource['revision']>;
  revision: string;
  timer?: ReturnType<typeof setTimeout>;
}

async function checkRevision(
  watches: ReadonlyMap<WSContext, Watch>,
  watch: Watch,
) {
  // A failed read skips one check. It does not close the socket.
  const revision = await watch.read(watch.page).catch(() => undefined);
  if (watches.get(watch.socket) !== watch) return;
  if (
    revision &&
    revision !== watch.revision &&
    watch.socket.readyState === WebSocket.OPEN
  ) {
    watch.revision = revision;
    watch.socket.send(
      JSON.stringify({ event: 'revision', revision } satisfies LiveMessage),
    );
  }
  watch.timer = setTimeout(
    () => checkRevision(watches, watch),
    REVISION_POLL_MS,
  ).unref();
}

function unwatch(watches: Map<WSContext, Watch>, socket: WSContext) {
  clearTimeout(watches.get(socket)?.timer);
  watches.delete(socket);
}

type Upgrade = (...args: ServerEventMap['upgrade']) => void;

/** Detach the adapter's listener so only owner upgrades reach it. */
function takeOwnerUpgrade(
  server: Server,
  inject: (server: Server) => void,
): Upgrade {
  const existing = new Set(server.listeners('upgrade'));
  inject(server);
  const added = server
    .listeners('upgrade')
    .filter((listener) => !existing.has(listener));
  const [owner] = added;
  if (!owner || added.length !== 1)
    throw new Error('Expected one new owner WebSocket upgrade listener');
  server.off('upgrade', owner);
  return owner;
}

function routeUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer<ArrayBuffer>,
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
      EXPECTED_UPGRADE,
    );
    if (route.split('?')[0] === LIVE_PATH) {
      owner(req, socket, head);
      return;
    }
    if (isReserved(decoded) || !upgrade) notFound();
    upgrade(route, origin, req, socket, head);
    appSockets.add(socket);
    socket.once('close', () => appSockets.delete(socket));
  } catch (error) {
    const status = failureStatus(error);
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  }
}

function broadcast(sockets: ReadonlySet<WSContext>, value: string) {
  for (const socket of sockets)
    if (socket.readyState === WebSocket.OPEN) socket.send(value);
}

export interface PageServer {
  readonly origin: string;
  viewing(): boolean;
  publish(snapshot: LiveSnapshot): void;
  close(): Promise<void>;
}

type LiveEnv = Env & { Variables: { actor: Owner } };

export async function startPageServer(
  { entryPath, fallback, upgrade, revision: read }: PageSource,
  artifact: string,
  key: string,
  { assets, join }: Assets,
  snapshot: (actor: Owner) => LiveSnapshot | undefined,
  register: (app: Hono<LiveEnv>, origin: () => string) => void,
  port = 0,
): Promise<PageServer> {
  let origin = '';
  let closing: Promise<void> | undefined;
  const app = new Hono<LiveEnv>().onError(fail).notFound(notFound);
  register(app, () => origin);

  const sockets = new Set<WSContext>();
  const watches = new Map<WSContext, Watch>();
  const forget = (socket: WSContext) => {
    sockets.delete(socket);
    unwatch(watches, socket);
  };
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({
    app,
  });
  app.get(
    LIVE_PATH,
    async (c, next) => {
      ensure(
        c.req.header('upgrade')?.toLowerCase() === 'websocket',
        EXPECTED_UPGRADE,
        'UPGRADE_REQUIRED',
      );
      c.set('actor', authenticateLive(c.req.raw, origin, key, artifact));
      await next();
    },
    upgradeWebSocket(({ req, var: { actor } }) => ({
      onOpen(_, socket) {
        if (closing) {
          socket.close(1001);
          return;
        }
        const value = snapshot(actor);
        if (!value) {
          socket.close(OWNER_POLICY_CLOSE);
          return;
        }
        sockets.add(socket);
        socket.send(snapshotMessage(value));
        const page = req.query('page');
        const revision = req.query('revision');
        if (!read || !page || !revision) return;
        const watch = { socket, page, read, revision };
        watches.set(socket, watch);
        checkRevision(watches, watch);
      },
      onClose: (_, socket) => forget(socket),
      onError: (_, socket) => forget(socket),
    })),
  );
  app.get(OPEN_PATH, ({ req }) => {
    const page = req.query('page');
    const sourcePath = page === undefined ? entryPath : checkEntryPath(page);
    return new Response(joinDocument(sourcePath, join), {
      headers: noStore(HTML_UTF8, {
        [CONTENT_SECURITY_POLICY_HEADER]: JOIN_POLICY,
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
  let owner: Upgrade;
  try {
    owner = takeOwnerUpgrade(server, injectWebSocket);
  } catch (error) {
    await closeListener(server);
    throw error;
  }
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
      Array.from(sockets).some(
        (socket) => socket.readyState === WebSocket.OPEN,
      ),
    publish: (view) => broadcast(sockets, snapshotMessage(view)),
    close() {
      if (closing) return closing;
      clearInterval(beat);
      for (const socket of watches.keys()) unwatch(watches, socket);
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
