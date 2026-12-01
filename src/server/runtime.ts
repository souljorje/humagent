import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import {
  type AgentView,
  OPEN_PATH,
  type OpenedSession,
  type OpenOnlyResult,
  type OwnerSnapshot,
  type WaitResult,
} from '@/protocol';
import {
  agentView,
  expireIdle,
  ownerView,
  type Session,
  type Write,
} from '@/session';
import { ensure } from '@/shared/validate';

import type { Assets } from './assets';
import { registerRpc } from './bridge/rpc';
import { closeListener } from './listener';
import { bindFileSource } from './pages/files';
import { type PageServer, startPageServer } from './pages/page-server';
import { bindAppSource } from './pages/proxy';
import type { PageSource } from './pages/sources';
import type { Claim } from './record';
import { commit, getSession, type Store, write } from './sessions/store';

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
  sweep?: ReturnType<typeof setInterval>;
  closing?: Promise<void>;
}

export function ownerSnapshot(session: Session): OwnerSnapshot {
  return { version: session.version, session: ownerView(session) };
}

export function agentStatus(runtime: Runtime, session: Session) {
  return agentView(
    session,
    runtime.waiting.has(session.id),
    runtime.working.has(session.id),
  ) as AgentView & { agent: NonNullable<OpenOnlyResult['agent']> };
}

async function startPage(
  runtime: Runtime,
  id: string,
  sessionKey: string,
  source: PageSource,
) {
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
  const running = runtime.pages.get(session.id);
  if (running) return running;
  ensure(session.sessionKey, 'Missing stored session key');
  const source =
    session.source.kind === 'url'
      ? bindAppSource(session.source.value, runtime.assets.page, [
          runtime.token,
          session.sessionKey,
        ])
      : bindFileSource(session.source, runtime.directory, runtime.assets.page);
  const started = startPage(runtime, session.id, session.sessionKey, source);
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

function publish(runtime: Runtime, session: Session, removed: boolean) {
  const page = runtime.pages.get(session.id);
  if (!page) return;
  const view = ownerSnapshot(session);
  if (!removed) {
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

export function sweepIdle(runtime: Runtime) {
  const at = Date.now();
  for (const [id, session] of runtime.store.sessions) {
    if (expireIdle(session, at)) continue;
    try {
      commit(runtime.store, null, id);
    } catch {
      // Keep the session intact and retry at the next sweep.
      continue;
    }
    publish(runtime, endedSnapshot(session), true);
    const waiter = runtime.waiting.get(id);
    if (waiter) settle(runtime, id, waiter, { status: 'ended', session: id });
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
  if (!result.session?.receipt) runtime.working.delete(session.id);
  const snapshot = result.session ?? endedSnapshot(session);
  if (result.session !== session)
    publish(runtime, snapshot, result.session === null);
  return { ...result, snapshot };
}

export function endSession(runtime: Runtime, id: string, discard?: boolean) {
  const { snapshot } = change(runtime, getSession(runtime.store, id), {
    type: 'end',
    role: 'agent',
    discard,
  });
  const waiter = runtime.waiting.get(snapshot.id);
  if (waiter)
    settle(runtime, snapshot.id, waiter, {
      status: 'ended',
      session: snapshot.id,
    });
  return { ...agentStatus(runtime, snapshot), ended: true as const };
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
  clearInterval(runtime.sweep);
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
