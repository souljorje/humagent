import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { WaitResult } from '@humagent/contracts/agent';
import { expireArtifacts } from '@humagent/core/cleanup';
import type {
  ApplicationPorts,
  ArtifactStorage,
  Listener,
  WaitSignal,
} from '@humagent/core/ports';

import { openStore } from './artifacts/store';
import { closeListener } from './http/listener';
import { createPageSessions, type PageSessions } from './pages/sessions';
import { resolveSource } from './pages/sources';
import type { DirectoryLock } from './runtime-discovery';
import { completedRetentionMs } from './settings';

const EXPIRY_INTERVAL = 60_000;

type Registration = Listener & {
  readonly onAbort: () => void;
};

export interface Runtime {
  readonly directory: string;
  readonly token: string;
  readonly lock: DirectoryLock;
  readonly store: ArtifactStorage;
  readonly pages: PageSessions;
  readonly listeners: Map<string, Registration>;
  origin: string;
  listener?: Server;
  expiry?: ReturnType<typeof setInterval>;
  closing?: Promise<void>;
}

function removeListener(
  runtime: Runtime,
  id: string,
  listener: Registration,
  signal: WaitSignal,
) {
  if (runtime.listeners.get(id) !== listener) return false;
  runtime.listeners.delete(id);
  signal.removeEventListener('abort', listener.onAbort);
  return true;
}

function reserve(
  runtime: Runtime,
  id: string,
  signal: WaitSignal,
  onAbort: (listener: Listener) => void,
) {
  const pending = Promise.withResolvers<WaitResult>();
  const listener: Registration = {
    result: pending.promise,
    onAbort: () => onAbort(listener),
    resolve(result) {
      if (!removeListener(runtime, id, listener, signal)) return false;
      pending.resolve(result);
      return true;
    },
    reject(error) {
      if (!removeListener(runtime, id, listener, signal)) return false;
      pending.reject(error);
      return true;
    },
  };
  runtime.listeners.set(id, listener);
  signal.addEventListener('abort', listener.onAbort, { once: true });
  if (signal.aborted) listener.onAbort();
  return listener;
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
    listeners: {
      current: (id) => runtime.listeners.get(id),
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
    listeners: new Map(),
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
  for (const listener of runtime.listeners.values()) listener.onAbort();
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
