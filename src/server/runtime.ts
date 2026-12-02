import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { Hono } from 'hono';

import {
  type LiveSnapshot,
  OPEN_PATH,
  type OpenedSession,
  type OwnerSnapshot,
  type WaitResult,
} from '@/protocol';
import {
  agentView,
  isIdleExpired,
  ownerView,
  type Role,
  type Session,
  type Write,
} from '@/session';
import { agentState, canSend } from '@/session/views';
import { ensure } from '@/shared/validate';

import { type Assets, loadAssets } from './assets';
import { closeListener, type Env } from './listener';
import { bindFileSource } from './pages/files';
import { type PageServer, startPageServer } from './pages/page-server';
import { bindAppSource } from './pages/proxy';
import type { PageSource } from './pages/sources';
import { readPorts, writePorts } from './ports';
import type { Claim } from './record';
import {
  commit,
  getSession,
  openStore,
  type Store,
  write,
} from './sessions/store';

const SWEEP_INTERVAL = 60_000;

export type Waiter = PromiseWithResolvers<WaitResult> & {
  readonly signal: AbortSignal;
  readonly onAbort: () => void;
};

export interface Runtime {
  readonly directory: string;
  readonly token: string;
  readonly claim: Claim;
  readonly store: Store;
  readonly assets: Assets;
  readonly registerOwnerRoutes: (
    app: Hono<Env>,
    session: Session,
    origin: () => string,
  ) => void;
  readonly pages: Map<string, Promise<PageServer>>;
  /** The last port of each session origin. */
  readonly ports: Map<string, number>;
  readonly retired: Set<Promise<void>>;
  readonly waiting: Map<string, Waiter>;
  readonly working: Set<string>;
  origin: string;
  listener?: Server;
  sweep?: ReturnType<typeof setInterval>;
  closing?: Promise<void>;
}

export function ownerSnapshot(session: Session): OwnerSnapshot {
  return { version: session.version, session: ownerView(session) };
}

/** Whether an agent waits on the session, and whether it works on its feedback. */
function presence(runtime: Runtime, id: string) {
  return { waiting: runtime.waiting.has(id), working: runtime.working.has(id) };
}

function liveSnapshot(runtime: Runtime, session: Session): LiveSnapshot {
  const { waiting, working } = presence(runtime, session.id);
  return {
    ...ownerSnapshot(session),
    agent: agentState(session, waiting, working),
    canSend: canSend(session, waiting),
  };
}

export function agentStatus(runtime: Runtime, session: Session) {
  const { waiting, working } = presence(runtime, session.id);
  return agentView(session, waiting, working);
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
  session: Session,
  source: PageSource,
) {
  const { id, sessionKey } = session;
  try {
    const page = await startPageServer(
      source,
      sessionKey,
      runtime.assets,
      () => {
        const current = runtime.store.sessions.get(id);
        return current && liveSnapshot(runtime, current);
      },
      (app, origin) => runtime.registerOwnerRoutes(app, session, origin),
      runtime.ports.get(id),
    );
    rememberPort(runtime, id, page.origin);
    return page;
  } catch (error) {
    runtime.pages.delete(id);
    throw error;
  }
}

/** Start the page server of a session. The wait that starts it sets the app's `Host`. */
export function pageServer(runtime: Runtime, session: Session, host?: string) {
  const running = runtime.pages.get(session.id);
  if (running) return running;
  let source: PageSource;
  if (session.source.kind === 'url') {
    ensure(host, 'Missing app host');
    source = bindAppSource(
      session.source.value,
      runtime.assets.page,
      [runtime.token, session.sessionKey],
      host,
    );
  } else
    source = bindFileSource(
      session.source,
      runtime.directory,
      runtime.assets.page,
    );
  const started = startPage(runtime, session, source);
  runtime.pages.set(session.id, started);
  return started;
}

/** The join page opens `entry` when it differs from the source entry page. */
export function openedSession(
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

function publish(runtime: Runtime, session: Session, removed = false) {
  const page = runtime.pages.get(session.id);
  if (!page) return;
  const view = liveSnapshot(runtime, session);
  if (!removed) {
    page.then((server) => server.publish(view)).catch(() => {});
    return;
  }
  runtime.pages.delete(session.id);
  const retired = page.then((server) => {
    server.publish(view);
    return server.close();
  });
  runtime.retired.add(retired);
  retired.finally(() => runtime.retired.delete(retired)).catch(() => {});
}

function publishCurrent(runtime: Runtime, id: string) {
  const session = runtime.store.sessions.get(id);
  if (session) publish(runtime, session);
}

function endedSnapshot(session: Session): Session {
  return {
    ...session,
    ended: true,
    version: session.version + 1,
    reviews: [],
    feedback: [],
    instruction: '',
  };
}

function settleEnded(runtime: Runtime, id: string) {
  const waiter = runtime.waiting.get(id);
  if (waiter) settle(runtime, id, waiter, { status: 'ended', session: id });
}

/** Delete the stored session, close its page, and settle its waiter as ended. */
function removeSession(runtime: Runtime, session: Session) {
  commit(runtime.store, null, session.id);
  runtime.working.delete(session.id);
  const snapshot = endedSnapshot(session);
  settleEnded(runtime, session.id);
  publish(runtime, snapshot, true);
  return snapshot;
}

function sweepIdle(runtime: Runtime) {
  const at = Date.now();
  for (const session of runtime.store.sessions.values()) {
    if (!isIdleExpired(session, at)) continue;
    try {
      removeSession(runtime, session);
    } catch {
      // Keep the session intact and retry at the next sweep.
    }
  }
}

type RuntimeWrite = Write extends infer T
  ? T extends Write
    ? Omit<T, 'at'>
    : never
  : never;

export function change(
  runtime: Runtime,
  session: Session,
  input: RuntimeWrite,
) {
  const result = write(runtime.store, session, { ...input, at: Date.now() });
  if (!result.session)
    return { ...result, snapshot: removeSession(runtime, session) };
  if (!result.session.receipt) runtime.working.delete(session.id);
  if (input.type === 'end') settleEnded(runtime, session.id);
  if (result.session !== session) publish(runtime, result.session);
  return { ...result, snapshot: result.session };
}

/** End a session for the agent or the owner. Return the ended session. */
export function endSession(
  runtime: Runtime,
  id: string,
  role: Role,
  discard?: boolean,
) {
  const { snapshot } = change(runtime, getSession(runtime.store, id), {
    type: 'end',
    role,
    discard,
  });
  return snapshot;
}

function release(runtime: Runtime, id: string, waiter: Waiter) {
  if (runtime.waiting.get(id) !== waiter) return false;
  runtime.waiting.delete(id);
  waiter.signal.removeEventListener('abort', waiter.onAbort);
  return true;
}

function settle(
  runtime: Runtime,
  id: string,
  waiter: Waiter,
  result: WaitResult,
) {
  if (!release(runtime, id, waiter)) return false;
  waiter.resolve(result);
  return true;
}

function interrupt(runtime: Runtime, id: string, waiter: Waiter) {
  if (settle(runtime, id, waiter, { status: 'interrupted', session: id }))
    publishCurrent(runtime, id);
}

export function reserve(runtime: Runtime, id: string, signal: AbortSignal) {
  const waiter: Waiter = {
    ...Promise.withResolvers<WaitResult>(),
    signal,
    onAbort: () => interrupt(runtime, id, waiter),
  };
  runtime.waiting.set(id, waiter);
  signal.addEventListener('abort', waiter.onAbort, { once: true });
  if (signal.aborted) waiter.onAbort();
  else publishCurrent(runtime, id);
  return waiter;
}

export function deliver(runtime: Runtime, session: Session) {
  const { id } = session;
  const waiter = runtime.waiting.get(id);
  if (!waiter) return;
  try {
    const { delivery, session: taken } = write(runtime.store, session, {
      type: 'take',
      role: 'agent',
      receipt: randomUUID(),
      at: Date.now(),
    });
    if (delivery && taken) {
      runtime.working.add(id);
      settle(runtime, id, waiter, { ...delivery, session: id });
      publish(runtime, taken);
    }
  } catch (error) {
    if (!release(runtime, id, waiter)) return;
    waiter.reject(error);
    publishCurrent(runtime, id);
  }
}

export function createRuntime(
  directory: string,
  claim: Claim,
  registerOwnerRoutes: Runtime['registerOwnerRoutes'],
): Runtime {
  const runtime: Runtime = {
    directory,
    claim,
    registerOwnerRoutes,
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
  runtime.sweep = setInterval(sweepIdle, SWEEP_INTERVAL, runtime).unref();
  return runtime;
}

async function shutDown(runtime: Runtime) {
  clearInterval(runtime.sweep);
  for (const [id, waiter] of runtime.waiting) interrupt(runtime, id, waiter);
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
