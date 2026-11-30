import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  OPEN_PATH,
  type OpenedSession,
  type OwnerSnapshot,
  type WaitResult,
} from '@/protocol';
import { agentView, ownerView, type Session, type Write } from '@/session';
import { ensure } from '@/shared/validate';
import type { Assets } from './assets';
import { registerRpc } from './bridge/rpc';
import { closeListener } from './listener';
import { startPageServer, type PageServer } from './pages/page-server';
import { sourceRoot } from './pages/sources';
import type { Claim } from './record';
import { write, type Store } from './sessions/store';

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
  readonly pages: Map<string, Promise<PageServer>>;
  readonly retired: Set<Promise<void>>;
  readonly waiting: Map<string, Waiter>;
  readonly working: Set<string>;
  origin: string;
  listener?: Server;
  closing?: Promise<void>;
}

export function ownerSnapshot(session: Session): OwnerSnapshot {
  return { version: session.version, session: ownerView(session) };
}

export const agentStatus = (runtime: Runtime, session: Session) =>
  agentView(
    session,
    runtime.waiting.has(session.id),
    runtime.working.has(session.id),
  );

async function startPage(runtime: Runtime, session: Session) {
  const { id, source, sessionKey } = session;
  ensure(sessionKey, 'Missing stored session key');
  try {
    return await startPageServer(
      source,
      sessionKey,
      runtime.assets,
      () => {
        const current = runtime.store.sessions.get(id);
        return current && ownerSnapshot(current);
      },
      (app, origin) =>
        registerRpc(
          app,
          runtime,
          { role: 'owner', session: id, key: sessionKey },
          origin,
        ),
    );
  } catch (error) {
    runtime.pages.delete(id);
    throw error;
  }
}

export function pageServer(runtime: Runtime, session: Session) {
  // Receipt recovery can use a stored source whose file no longer exists.
  sourceRoot(session.source.value, runtime.directory);
  const running = runtime.pages.get(session.id);
  if (running) return running;
  const started = startPage(runtime, session);
  runtime.pages.set(session.id, started);
  return started;
}

export function openedSession(
  session: Session,
  page: PageServer,
): OpenedSession {
  return {
    session: session.id,
    url: `${page.origin}${OPEN_PATH}#${session.sessionKey}`,
    viewing: page.viewing(),
    source: { kind: session.source.kind, value: session.source.value },
    note: 'Humagent serves supported files in the source directory.',
  };
}

function publish(runtime: Runtime, session: Session, next: Session | null) {
  const page = runtime.pages.get(session.id);
  if (!page) return;
  const view = ownerSnapshot(
    next ?? {
      ...session,
      ended: true,
      version: session.version + 1,
      reviews: [],
      feedback: [],
      instruction: '',
    },
  );
  if (next) {
    void page.then((server) => server.publish(view)).catch(() => {});
    return;
  }
  runtime.pages.delete(session.id);
  const retired = page.then((server) => {
    server.publish(view);
    return server.close();
  });
  runtime.retired.add(retired);
  void retired.finally(() => runtime.retired.delete(retired)).catch(() => {});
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
  if (!result.session?.receipt) runtime.working.delete(session.id);
  if (result.session !== session) publish(runtime, session, result.session);
  return result;
}

export function release(runtime: Runtime, id: string, waiter: Waiter) {
  if (runtime.waiting.get(id) !== waiter) return false;
  runtime.waiting.delete(id);
  waiter.signal.removeEventListener('abort', waiter.onAbort);
  return true;
}

export function settle(
  runtime: Runtime,
  id: string,
  waiter: Waiter,
  result: WaitResult,
) {
  if (release(runtime, id, waiter)) waiter.resolve(result);
}

export function reserve(runtime: Runtime, id: string, signal: AbortSignal) {
  ensure(
    !runtime.waiting.has(id),
    'Another agent is already waiting',
    'LISTENER_ACTIVE',
    409,
  );
  const waiter: Waiter = {
    ...Promise.withResolvers<WaitResult>(),
    signal,
    onAbort: () =>
      settle(runtime, id, waiter, { status: 'interrupted', session: id }),
  };
  runtime.waiting.set(id, waiter);
  signal.addEventListener('abort', waiter.onAbort, { once: true });
  if (signal.aborted) waiter.onAbort();
  return waiter;
}

export function deliver(runtime: Runtime, session: Session) {
  const { id } = session;
  const waiter = runtime.waiting.get(id);
  if (!waiter) return;
  try {
    const { delivery } = change(runtime, session, {
      type: 'take',
      role: 'agent',
      receipt: randomUUID(),
    });
    if (delivery) {
      runtime.working.add(id);
      settle(runtime, id, waiter, { ...delivery, session: id });
    }
  } catch (error) {
    if (release(runtime, id, waiter)) waiter.reject(error);
  }
}

async function shutDown(runtime: Runtime) {
  for (const [id, waiter] of runtime.waiting)
    settle(runtime, id, waiter, { status: 'interrupted', session: id });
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
