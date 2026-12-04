import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import path from 'node:path';

import type { OpenedArtifact, WaitResult } from '@humagent/contracts/schemas';
import type { LiveSnapshot } from '@humagent/contracts/values';
import { OPEN_PATH } from '@humagent/contracts/wire';
import type { Artifact } from '@humagent/core/artifact';
import { liveView, sweepIdle } from '@humagent/core/artifacts';
import { OperationError } from '@humagent/core/errors';
import type {
  ApplicationPorts,
  ArtifactStorage,
  OpenPage,
  SourceTarget,
  Waiter,
  WaitSignal,
} from '@humagent/core/ports';
import { registerRpc } from '@humagent/server/rpc';
import { Failure } from '@humagent/server/validation';

import { appTarget } from './app-url';
import { openStore } from './artifacts/store';
import { type Assets, loadAssets } from './assets';
import { authenticate } from './auth';
import { closeListener } from './listener';
import { bindFileSource } from './pages/files';
import { type PageServer, startPageServer } from './pages/page-server';
import { bindAppSource } from './pages/proxy';
import { fileSourceOf, isUrl, type PageSource } from './pages/sources';
import { readPorts, writePorts } from './ports';
import type { Claim } from './record';

const SWEEP_INTERVAL = 60_000;

type BoundPage = PageServer & OpenPage;
interface PageBinding {
  readonly pending: Promise<BoundPage>;
  page?: BoundPage;
}

type Registration = Waiter & {
  readonly onAbort: () => void;
};

export interface Runtime {
  readonly directory: string;
  readonly token: string;
  readonly claim: Claim;
  readonly store: ArtifactStorage;
  readonly assets: Assets;
  readonly pages: Map<string, PageBinding>;
  /** The last port of each session origin. */
  readonly ports: Map<string, number>;
  readonly retired: Set<Promise<void>>;
  readonly waiting: Map<string, Registration>;
  origin: string;
  listener?: Server;
  sweep?: ReturnType<typeof setInterval>;
  closing?: Promise<void>;
}

/** Save the port of a session origin, and forget the ports of removed artifacts. */
function rememberPort(runtime: Runtime, id: string, origin: string) {
  const port = Number(new URL(origin).port);
  if (runtime.ports.get(id) === port) return;
  runtime.ports.set(id, port);
  writePorts(runtime.directory, runtime.ports);
}

async function startPage(
  runtime: Runtime,
  ports: ApplicationPorts,
  artifact: Artifact,
  source: PageSource,
) {
  const { id, sessionKey } = artifact;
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
          artifact: id,
          key: sessionKey,
        }),
      ),
    runtime.ports.get(id),
  );
  return {
    ...page,
    opened: (entry?: string) => openedArtifact(artifact, page, entry),
  };
}

async function pageServer(
  runtime: Runtime,
  ports: ApplicationPorts,
  artifact: Artifact,
) {
  const { id, source, sessionKey } = artifact;
  const running = runtime.pages.get(id);
  if (running) return running.pending;
  const served =
    source.kind === 'url'
      ? bindAppSource(
          source.value,
          runtime.assets.page,
          [runtime.token, sessionKey],
          source.host,
        )
      : bindFileSource(source, runtime.directory, runtime.assets.page);
  const binding: PageBinding = {
    pending: startPage(runtime, ports, artifact, served),
  };
  runtime.pages.set(id, binding);
  try {
    const page = await binding.pending;
    if (runtime.pages.get(id) === binding) {
      binding.page = page;
      rememberPort(runtime, id, page.origin);
    }
    return page;
  } catch (error) {
    if (runtime.pages.get(id) === binding) runtime.pages.delete(id);
    throw error;
  }
}

/** The join page opens `entry` when it differs from the source entry page. */
function openedArtifact(
  artifact: Artifact,
  page: PageServer,
  entry?: string,
): OpenedArtifact {
  const query =
    entry && entry !== '/' ? '?' + new URLSearchParams({ page: entry }) : '';
  return {
    artifact: artifact.id,
    url: `${page.origin}${OPEN_PATH}${query}#${artifact.sessionKey}`,
    viewing: page.viewing(),
    source: { kind: artifact.source.kind, value: artifact.source.value },
    note:
      artifact.source.kind === 'url'
        ? 'Humagent serves the local application on this session origin.'
        : 'Humagent serves supported files in the source directory.',
  };
}

function publish(runtime: Runtime, id: string, snapshot: LiveSnapshot) {
  runtime.pages.get(id)?.page?.publish(snapshot);
}

function retire(runtime: Runtime, id: string) {
  const binding = runtime.pages.get(id);
  runtime.pages.delete(id);
  if (runtime.ports.delete(id)) writePorts(runtime.directory, runtime.ports);
  if (!binding) return;
  const retired = binding.pending.then((page) => page.close());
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

function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function applicationPorts(runtime: Runtime): ApplicationPorts {
  const ports: ApplicationPorts = {
    storage: runtime.store,
    now: Date.now,
    ids: {
      next: randomUUID,
      credential: () => randomBytes(32).toString('hex'),
    },
    sources: {
      title: (source) => path.basename(source.value) || source.value,
      identify: identifySource,
      resolveFile: (value, network) =>
        fileSourceOf(value, runtime.directory, network).catch(sourceFailure),
      open: (artifact) =>
        pageServer(runtime, ports, artifact).catch(sourceFailure),
    },
    notifications: {
      publish: (id, snapshot) => publish(runtime, id, snapshot),
      viewing: (id) => {
        const binding = runtime.pages.get(id);
        return !!binding && (binding.page?.viewing() ?? true);
      },
      retire: (id) => retire(runtime, id),
    },
    waiters: {
      current: (id) => runtime.waiting.get(id),
      reserve: (id, signal, onAbort) => reserve(runtime, id, signal, onAbort),
      conflictCommands: (id, from, to) => {
        const home = shellQuote(runtime.directory);
        return {
          transferCommand: `humagent transfer ${id} --from ${from} --to ${to} --home ${home}`,
          waitCommand: `humagent wait ${id} --attempt ${to} --home ${home}`,
        };
      },
    },
    runtime: {
      closing: () => !!runtime.closing,
      stop: () => {
        // Let the stop reply leave before closing the listener.
        setTimeout(() => closeRuntime(runtime), 25);
      },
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
    origin: '',
  };
  const ports = applicationPorts(runtime);
  sweepIdle(ports);
  runtime.sweep = setInterval(() => {
    try {
      sweepIdle(ports);
    } catch (error) {
      console.error(error);
    }
  }, SWEEP_INTERVAL).unref();
  return { runtime, ports };
}

async function shutDown(runtime: Runtime) {
  clearInterval(runtime.sweep);
  for (const waiter of runtime.waiting.values()) waiter.onAbort();
  try {
    const pages = Array.from(runtime.pages.values(), async (page) =>
      (await page.pending).close(),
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
