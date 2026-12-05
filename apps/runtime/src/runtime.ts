import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { WaitResult } from '@humagent/contracts/agent';
import { expireArtifacts } from '@humagent/core/cleanup';
import type {
  ApplicationPorts,
  ArtifactStorage,
  Waiter,
  WaitSignal,
} from '@humagent/core/ports';

import { openStore } from './artifacts/store';
import { closeListener } from './http/listener';
import { createPageSessions, type PageSessions } from './pages/sessions';
import { resolveSource } from './pages/sources';
import type { DirectoryLock } from './runtime-discovery';
import { completedRetentionMs } from './settings';

const EXPIRY_INTERVAL = 60_000;

type Registration = Waiter & {
  readonly onAbort: () => void;
};

export interface Runtime {
  readonly directory: string;
  readonly token: string;
  readonly lock: DirectoryLock;
  readonly store: ArtifactStorage;
  readonly pages: PageSessions;
  readonly waiting: Map<string, Registration>;
  origin: string;
  listener?: Server;
  expiry?: ReturnType<typeof setInterval>;
  closing?: Promise<void>;
}

function removeWaiter(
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
      if (!removeWaiter(runtime, id, waiter, signal)) return false;
      pending.resolve(result);
      return true;
    },
    reject(error) {
      if (!removeWaiter(runtime, id, waiter, signal)) return false;
      pending.reject(error);
      return true;
    },
  };
  runtime.waiting.set(id, waiter);
  signal.addEventListener('abort', waiter.onAbort, { once: true });
  if (signal.aborted) waiter.onAbort();
  return waiter;
}

function applicationPorts(runtime: Runtime): ApplicationPorts {
  const ports: ApplicationPorts = {
    completedRetentionMs: completedRetentionMs(),
    storage: runtime.store,
    now: Date.now,
    ids: {
      next: randomUUID,
      credential: () => randomBytes(32).toString('hex'),
    },
    sources: {
      resolve: (value, network) =>
        resolveSource(runtime.directory, value, network),
    },
    pages: runtime.pages,
    waiters: {
      current: (id) => runtime.waiting.get(id),
      reserve: (id, signal, onAbort) => reserve(runtime, id, signal, onAbort),
    },
    runtime: {
      closing: () => !!runtime.closing,
      stop: () => {
        // Let the Stop result leave before closing the listener.
        setTimeout(() => closeRuntime(runtime), 25);
      },
    },
  };
  return ports;
}

export function createRuntime(directory: string, lock: DirectoryLock) {
  const token = randomBytes(32).toString('hex');
  const pages = createPageSessions(
    directory,
    token,
    (): ApplicationPorts => ports,
  );
  const runtime: Runtime = {
    directory,
    lock,
    token,
    store: openStore(directory),
    pages,
    waiting: new Map(),
    origin: '',
  };
  const ports = applicationPorts(runtime);
  expireArtifacts(ports);
  runtime.expiry = setInterval(() => {
    try {
      expireArtifacts(ports);
    } catch (error) {
      console.error(error);
    }
  }, EXPIRY_INTERVAL).unref();
  return { runtime, ports };
}

async function stop(runtime: Runtime) {
  clearInterval(runtime.expiry);
  for (const waiter of runtime.waiting.values()) waiter.onAbort();
  try {
    const pages = runtime.pages.closeAllSessions();
    const listener = runtime.listener;
    const timeout =
      listener && setTimeout(() => listener.closeAllConnections(), 1000);
    timeout?.unref();
    try {
      await Promise.allSettled([
        pages,
        ...(listener ? [closeListener(listener)] : []),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    runtime.lock.unlock();
  }
}

export function closeRuntime(runtime: Runtime) {
  runtime.closing ??= stop(runtime);
  return runtime.closing;
}
