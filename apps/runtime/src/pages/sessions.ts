import type { OpenedArtifact } from '@humagent/contracts/agent';
import type { WatchSnapshot } from '@humagent/contracts/owner';
import { OPEN_PATH } from '@humagent/contracts/wire';
import { type Artifact, sourceIdentity } from '@humagent/core/artifact';
import { watch } from '@humagent/core/owner';
import type { ApplicationPorts, OpenPage, Pages } from '@humagent/core/ports';
import { registerOwnerRpc } from '@humagent/rpc-server/rpc';

import { type Assets, loadAssets } from '#runtime/assets';
import { authenticateOwner } from '#runtime/http/auth';

import { bindFileSource } from './files';
import { type PageServer, startPageServer } from './page-server';
import { bindAppSource } from './proxy';
import { readPorts, writePorts } from './session-ports';
import type { PageSource } from './sources';

type BoundPage = PageServer & OpenPage;
interface PageBinding {
  readonly pending: Promise<BoundPage>;
  page?: BoundPage;
}

interface PageBindings {
  readonly directory: string;
  readonly token: string;
  readonly assets: Assets;
  readonly pages: Map<string, PageBinding>;
  readonly sessionPorts: Map<string, number>;
  readonly closing: Set<Promise<void>>;
}

export interface PageSessions extends Pages {
  closeAllSessions(): Promise<void>;
}

/** Save the last port of a session origin. */
function rememberPort(state: PageBindings, id: string, origin: string) {
  const port = Number(new URL(origin).port);
  if (state.sessionPorts.get(id) === port) return;
  state.sessionPorts.set(id, port);
  writePorts(state.directory, state.sessionPorts);
}

async function startPage(
  state: PageBindings,
  ports: ApplicationPorts,
  artifact: Artifact,
  source: PageSource,
) {
  const { id, sessionKey } = artifact;
  const page = await startPageServer(
    source,
    id,
    sessionKey,
    state.assets,
    (actor) => watch(ports, actor),
    (app, origin) =>
      registerOwnerRpc(app, ports, (request) =>
        authenticateOwner(request, origin(), id, sessionKey),
      ),
    state.sessionPorts.get(id),
  );
  return {
    ...page,
    opened: (entry?: string) => openedArtifact(artifact, page, entry),
  };
}

async function open(
  state: PageBindings,
  ports: ApplicationPorts,
  artifact: Artifact,
) {
  const { id, source, sessionKey } = artifact;
  const running = state.pages.get(id);
  if (running) return running.pending;
  const served =
    source.kind === 'url'
      ? bindAppSource(
          source.value,
          state.assets.page,
          [state.token, sessionKey],
          source.host,
        )
      : bindFileSource(source, state.directory, state.assets.page);
  const binding: PageBinding = {
    pending: startPage(state, ports, artifact, served),
  };
  state.pages.set(id, binding);
  try {
    const page = await binding.pending;
    if (state.pages.get(id) === binding) {
      binding.page = page;
      rememberPort(state, id, page.origin);
    }
    return page;
  } catch (error) {
    if (state.pages.get(id) === binding) state.pages.delete(id);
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
    source: sourceIdentity(artifact.source),
    note:
      artifact.source.kind === 'url'
        ? 'Humagent serves the local application on this session origin.'
        : 'Humagent serves supported files in the source directory.',
  };
}

function notifyWatchers(
  state: PageBindings,
  id: string,
  project: () => WatchSnapshot,
) {
  return state.pages.get(id)?.page?.notifyWatchers(project);
}

function close(state: PageBindings, id: string) {
  const binding = state.pages.get(id);
  state.pages.delete(id);
  if (state.sessionPorts.delete(id))
    writePorts(state.directory, state.sessionPorts);
  if (!binding) return;
  const closing = binding.pending.then((page) => page.close());
  state.closing.add(closing);
  closing.finally(() => state.closing.delete(closing)).catch(() => {});
}

async function closeAllSessions(state: PageBindings) {
  const pages = Array.from(state.pages.values(), async ({ pending }) =>
    (await pending).close(),
  );
  await Promise.allSettled([...pages, ...state.closing]);
}

export function createPageSessions(
  directory: string,
  token: string,
  application: () => ApplicationPorts,
): PageSessions {
  const state: PageBindings = {
    directory,
    token,
    assets: loadAssets(),
    pages: new Map(),
    sessionPorts: readPorts(directory),
    closing: new Set(),
  };
  return {
    open: (artifact) => open(state, application(), artifact),
    notifyWatchers: (id, project) => notifyWatchers(state, id, project),
    close: (id) => close(state, id),
    closeAllSessions: () => closeAllSessions(state),
  };
}
