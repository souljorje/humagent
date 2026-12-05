import {
  type IncomingMessage,
  type Server,
  type ServerEventMap,
  STATUS_CODES,
} from 'node:http';
import type { Duplex } from 'node:stream';

import { createNodeWebSocket } from '@hono/node-ws';
import type { WatchMessage, WatchSnapshot } from '@humagent/contracts/owner';
import {
  HEARTBEAT_INTERVAL_MS,
  OPEN_PATH,
  OWNER_POLICY_CLOSE,
  WATCH_PATH,
} from '@humagent/contracts/wire';
import type { Owner } from '@humagent/core/authorization';
import { ensure } from '@humagent/core/errors';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';

import { ASSET_PREFIX, type Assets } from '#runtime/assets';
import { authenticateWatch } from '#runtime/http/auth';
import { closeListener, type Env, listen } from '#runtime/http/listener';
import { isReserved, requestPath, requireEntryPath } from '#runtime/http/paths';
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

const HEARTBEAT = JSON.stringify({ event: 'heartbeat' } satisfies WatchMessage);
const EXPECTED_UPGRADE = 'Expected a WebSocket upgrade';

const snapshotMessage = (view: WatchSnapshot) =>
  JSON.stringify({
    event: 'snapshot',
    serverVersion: version,
    ...view,
  } satisfies WatchMessage);

const REVISION_POLL_MS = 1000;

interface RevisionPoll {
  readonly read: ReturnType<NonNullable<PageSource['watchRevision']>>;
  readonly sockets: Map<WSContext, string>;
  timer?: ReturnType<typeof setTimeout>;
}

async function pollRevision(
  polls: ReadonlyMap<string, RevisionPoll>,
  page: string,
  poll: RevisionPoll,
) {
  // Skip a failed read and try again on the next poll.
  const revision = await poll.read().catch(() => undefined);
  if (polls.get(page) !== poll) return;
  if (revision) {
    let message: string | undefined;
    for (const [socket, previous] of poll.sockets) {
      if (revision === previous || socket.readyState !== WebSocket.OPEN)
        continue;
      poll.sockets.set(socket, revision);
      message ??= JSON.stringify({
        event: 'revision',
        revision,
      } satisfies WatchMessage);
      socket.send(message);
    }
  }
  poll.timer = setTimeout(
    () => pollRevision(polls, page, poll),
    REVISION_POLL_MS,
  ).unref();
}

function watchPage(
  polls: Map<string, RevisionPoll>,
  page: string,
  open: NonNullable<PageSource['watchRevision']>,
  socket: WSContext,
  revision: string,
) {
  const existing = polls.get(page);
  if (existing) {
    existing.sockets.set(socket, revision);
    return;
  }
  const poll: RevisionPoll = {
    read: open(page),
    sockets: new Map([[socket, revision]]),
  };
  polls.set(page, poll);
  pollRevision(polls, page, poll);
}

function unwatchPage(
  polls: Map<string, RevisionPoll>,
  page: string,
  socket: WSContext,
) {
  const poll = polls.get(page);
  if (!poll) return;
  poll.sockets.delete(socket);
  if (poll.sockets.size) return;
  clearTimeout(poll.timer);
  polls.delete(page);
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
    if (route.split('?')[0] === WATCH_PATH) {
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

function isViewing(sockets: ReadonlySet<WSContext>) {
  return sockets
    .values()
    .some((socket) => socket.readyState === WebSocket.OPEN);
}

function broadcast(sockets: ReadonlySet<WSContext>, value: string) {
  for (const socket of sockets)
    if (socket.readyState === WebSocket.OPEN) socket.send(value);
}

export interface PageServer {
  readonly origin: string;
  viewing(): boolean;
  notifyWatchers(project: () => WatchSnapshot): WatchSnapshot | undefined;
  close(): Promise<void>;
}

type WatchEnv = Env & { Variables: { actor: Owner } };

export async function startPageServer(
  { entryPath, fallback, upgrade, watchRevision }: PageSource,
  artifact: string,
  key: string,
  { assets, join }: Assets,
  snapshot: (actor: Owner) => WatchSnapshot | undefined,
  register: (app: Hono<WatchEnv>, origin: () => string) => void,
  port = 0,
): Promise<PageServer> {
  let origin = '';
  let closing: Promise<void> | undefined;
  const app = new Hono<WatchEnv>().onError(fail).notFound(notFound);
  register(app, () => origin);

  const sockets = new Set<WSContext>();
  const polls = new Map<string, RevisionPoll>();
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({
    app,
  });
  app.get(
    WATCH_PATH,
    async (c, next) => {
      ensure(
        c.req.header('upgrade')?.toLowerCase() === 'websocket',
        EXPECTED_UPGRADE,
        'UPGRADE_REQUIRED',
      );
      c.set('actor', authenticateWatch(c.req.raw, origin, key, artifact));
      await next();
    },
    upgradeWebSocket(({ req, var: { actor } }) => {
      const page = req.query('page');
      const revision = req.query('revision');
      const forget = (_: Event, socket: WSContext) => {
        sockets.delete(socket);
        if (page) unwatchPage(polls, page, socket);
      };
      return {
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
          if (watchRevision && page && revision)
            watchPage(polls, page, watchRevision, socket, revision);
        },
        onClose: forget,
        onError: forget,
      };
    }),
  );
  app.get(OPEN_PATH, ({ req }) => {
    const page = req.query('page');
    const sourcePath = page === undefined ? entryPath : requireEntryPath(page);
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
    HEARTBEAT_INTERVAL_MS,
  );
  beat.unref();

  return {
    origin,
    viewing: () => isViewing(sockets),
    notifyWatchers(project) {
      if (!isViewing(sockets)) return;
      const snapshot = project();
      broadcast(sockets, snapshotMessage(snapshot));
      return snapshot;
    },
    close() {
      if (closing) return closing;
      clearInterval(beat);
      for (const poll of polls.values()) clearTimeout(poll.timer);
      polls.clear();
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
