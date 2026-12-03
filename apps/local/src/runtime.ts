import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import path from 'node:path';

import type { OpenedSession, WaitResult } from '@humagent/contracts/schemas';
import type { LiveSnapshot } from '@humagent/contracts/values';
import { OPEN_PATH } from '@humagent/contracts/wire';
import { OperationError } from '@humagent/core/errors';
import type {
  ApplicationPorts,
  OpenPage,
  SourceTarget,
  Waiter,
  WaitSignal,
} from '@humagent/core/ports';
import type { Session } from '@humagent/core/session';
import { liveView, sweepIdle } from '@humagent/core/sessions';
import { registerRpc } from '@humagent/server/rpc';
import { ensure, Failure } from '@humagent/server/validation';

import { appTarget } from './app-url';
import { type Assets, loadAssets } from './assets';
import { authenticate } from './auth';
import { closeListener } from './listener';
import { bindFileSource } from './pages/files';
import { type PageServer, startPageServer } from './pages/page-server';
import { bindAppSource } from './pages/proxy';
import { fileSourceOf, isUrl, type PageSource } from './pages/sources';
import { readPorts, writePorts } from './ports';
import type { Claim } from './record';
import { commit, openStore, type Store } from './sessions/store';

const SWEEP_INTERVAL = 60_000;

type BoundPage = PageServer & OpenPage;

type Registration = Waiter & {
  readonly onAbort: () => void;
};

export interface Runtime {
  readonly directory: string;
  readonly token: string;
  readonly claim: Claim;
  readonly store: Store;
  readonly assets: Assets;
  readonly pages: Map<string, Promise<BoundPage>>;
  /** The last port of each session origin. */
  readonly ports: Map<string, number>;
  readonly retired: Set<Promise<void>>;
  readonly waiting: Map<string, Registration>;
  readonly working: Set<string>;
  origin: string;
  listener?: Server;
  sweep?: ReturnType<typeof setInterval>;
  closing?: Promise<void>;
}

/** Save the port of a session origin, and forget the ports of removed sessions. */
function rememberPort(runtime: Runtime, id: string, origin: string) {
  const port = Number(new URL(origin).port);
  if (runtime.ports.get(id) === port) return;
  runtime.ports.set(id, port);
  for (const saved of runtime.ports.keys())
    if (!runtime.store.sessions.has(saved)) runtime.ports.delete(saved);
  writePorts(runtime.directory, runtime.ports);
}

async function startPage(
  runtime: Runtime,
  ports: ApplicationPorts,
  session: Session,
  source: PageSource,
) {
  const { id, sessionKey } = session;
  try {
    const page = await startPageServer(
      source,
      id,
      sessionKey,
      runtime.assets,
      (actor) => liveView(ports, actor),
      (app, origin) =>
        registerRpc(app, ports, (request) =>
          authenticate(request, origin(), {
            role: 'owner',
            session: id,
            key: sessionKey,
          }),
        ),
      runtime.ports.get(id),
    );
    rememberPort(runtime, id, page.origin);
    return {
      ...page,
      opened: (entry?: string) => openedSession(session, page, entry),
    };
  } catch (error) {
    runtime.pages.delete(id);
    throw error;
  }
}

/** Start the page server of a session. The wait that starts it sets the app's `Host`. */
async function pageServer(
  runtime: Runtime,
  ports: ApplicationPorts,
  session: Session,
  target: SourceTarget,
) {
  const running = runtime.pages.get(session.id);
  if (running) return running;
  let source: PageSource;
  if (session.source.kind === 'url') {
    ensure(target.kind === 'url', 'Missing app host');
    source = bindAppSource(
      session.source.value,
      runtime.assets.page,
      [runtime.token, session.sessionKey],
      target.host,
    );
  } else
    source = bindFileSource(
      session.source,
      runtime.directory,
      runtime.assets.page,
    );
  const started = startPage(runtime, ports, session, source);
  runtime.pages.set(session.id, started);
  return started;
}

/** The join page opens `entry` when it differs from the source entry page. */
function openedSession(
  session: Session,
  page: PageServer,
  entry?: string,
): OpenedSession {
  const query =
    entry && entry !== '/' ? '?' + new URLSearchParams({ page: entry }) : '';
  return {
    session: session.id,
    url: `${page.origin}${OPEN_PATH}${query}#${session.sessionKey}`,
    viewing: page.viewing(),
    source: { kind: session.source.kind, value: session.source.value },
    note:
      session.source.kind === 'url'
        ? 'Humagent serves the local application on this session origin.'
        : 'Humagent serves supported files in the source directory.',
  };
}

function publish(
  runtime: Runtime,
  id: string,
  snapshot: () => LiveSnapshot,
  removed: boolean,
) {
  const page = runtime.pages.get(id);
  if (!page) return;
  const view = snapshot();
  if (!removed) {
    page.then((server) => server.publish(view)).catch(() => {});
    return;
  }
  runtime.pages.delete(id);
  const retired = page.then((server) => {
    server.publish(view);
    return server.close();
  });
  runtime.retired.add(retired);
  retired.finally(() => runtime.retired.delete(retired)).catch(() => {});
}

function release(
  runtime: Runtime,
  id: string,
  waiter: Registration,
  signal: WaitSignal,
) {
  if (runtime.waiting.get(id) !== waiter) return false;
  runtime.waiting.delete(id);
  signal.removeEventListener('abort', waiter.onAbort);
  return true;
}

function reserve(
  runtime: Runtime,
  id: string,
  signal: WaitSignal,
  onAbort: (waiter: Waiter) => void,
) {
  const pending = Promise.withResolvers<WaitResult>();
  const waiter: Registration = {
    result: pending.promise,
    onAbort: () => onAbort(waiter),
    resolve(result) {
      if (!release(runtime, id, waiter, signal)) return false;
      pending.resolve(result);
      return true;
    },
    reject(error) {
      if (!release(runtime, id, waiter, signal)) return false;
      pending.reject(error);
      return true;
    },
  };
  runtime.waiting.set(id, waiter);
  signal.addEventListener('abort', waiter.onAbort, { once: true });
  if (signal.aborted) waiter.onAbort();
  return waiter;
}

function sourceFailure(error: unknown): never {
  if (error instanceof Failure) {
    switch (error.code) {
      case 'FORBIDDEN':
      case 'INVALID_INPUT':
      case 'INVALID_PATH':
      case 'NOT_FOUND':
        throw new OperationError(error.code, error.message);
    }
  }
  throw error;
}

function identifySource(input: string): SourceTarget {
  if (!isUrl(input)) return { kind: 'file', value: path.resolve(input) };
  try {
    const { source, entry, host } = appTarget(input);
    return { kind: 'url', value: source, entry, host };
  } catch (error) {
    return sourceFailure(error);
  }
}

function applicationPorts(runtime: Runtime): ApplicationPorts {
  const ports: ApplicationPorts = {
    sessions: runtime.store.sessions,
    readErrors: runtime.store.errors,
    persist: (id, session) => commit(runtime.store, session, id),
    now: Date.now,
    newId: randomUUID,
    newSessionKey: () => randomBytes(32).toString('hex'),
    sourceTitle: (source) => path.basename(source.value),
    identifySource,
    resolveFile: (value, network) =>
      fileSourceOf(value, runtime.directory, network).catch(sourceFailure),
    openPage: (session, target) =>
      pageServer(runtime, ports, session, target).catch(sourceFailure),
    presence: (id) => ({
      waiting: runtime.waiting.has(id),
      working: runtime.working.has(id),
    }),
    setWorking: (id, working) =>
      working ? runtime.working.add(id) : runtime.working.delete(id),
    waiter: (id) => runtime.waiting.get(id),
    reserve: (id, signal, onAbort) => reserve(runtime, id, signal, onAbort),
    publish: (id, view, removed) => publish(runtime, id, view, removed),
    closing: () => !!runtime.closing,
    stop: () => {
      // Let the stop reply leave before closing the listener.
      setTimeout(() => closeRuntime(runtime), 25);
    },
  };
  return ports;
}

export function createRuntime(directory: string, claim: Claim) {
  const runtime: Runtime = {
    directory,
    claim,
    assets: loadAssets(),
    token: randomBytes(32).toString('hex'),
    store: openStore(directory),
    pages: new Map(),
    ports: readPorts(directory),
    retired: new Set(),
    waiting: new Map(),
    working: new Set(),
    origin: '',
  };
  const ports = applicationPorts(runtime);
  sweepIdle(ports, true);
  runtime.sweep = setInterval(sweepIdle, SWEEP_INTERVAL, ports).unref();
  return { runtime, ports };
}

async function shutDown(runtime: Runtime) {
  clearInterval(runtime.sweep);
  for (const waiter of runtime.waiting.values()) waiter.onAbort();
  try {
    const pages = Array.from(runtime.pages.values(), async (page) =>
      (await page).close(),
    );
    const listener = runtime.listener;
    const stop =
      listener && setTimeout(() => listener.closeAllConnections(), 1000);
    stop?.unref();
    try {
      await Promise.allSettled([
        ...pages,
        ...runtime.retired,
        ...(listener ? [closeListener(listener)] : []),
      ]);
    } finally {
      clearTimeout(stop);
    }
  } finally {
    runtime.claim.release();
  }
}

export function closeRuntime(runtime: Runtime) {
  runtime.closing ??= shutDown(runtime);
  return runtime.closing;
}
