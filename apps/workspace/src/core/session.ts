import { createOwnerClient, type OwnerClient } from '@humagent/client/owner';
import { RpcError } from '@humagent/client/reply';
import type { Input } from '@humagent/contracts/operations';
import { errorMessage } from '@humagent/contracts/values';
import {
  AGENT_STATES,
  LIVE_HEARTBEAT_MS,
  LIVE_KEY_PREFIX,
  LIVE_PATH,
  LIVE_PROTOCOL,
  type LiveMessage,
  type OwnerActivity,
  type OwnerBootstrap,
  type OwnerSnapshot,
} from '@humagent/contracts/wire';

import { type Signal, signal } from '#workspace/signal';

export type Connection =
  'connecting' | 'connected' | 'reconnecting' | 'stopped';

const RETRY_DELAYS = [1000, 2000, 5000, 10000];
const WRITE_TIMEOUT_MS = 10000;
const UPDATED = 'Humagent was updated. Reload the page.';
const GONE = 'This session no longer exists.';
const ENDED = 'Session ended.';

interface Runtime {
  readonly client: OwnerClient;
  readonly url: URL;
  readonly protocols: string[];
  /** The server version that served this page. */
  readonly serverVersion: string;
  readonly connection: Signal<Connection>;
  readonly snapshot: Signal<OwnerSnapshot | undefined>;
  readonly activity: Signal<OwnerActivity | undefined>;
  /** The latest source revision of this page that the server reported. */
  readonly revision: Signal<string>;
  readonly error: Signal<string>;
  readonly writing: Signal<Promise<OwnerSnapshot | string> | undefined>;
  readonly finishOpening: () => void;
  readonly busy: () => boolean;
  readonly accept: (snapshot: OwnerSnapshot) => void;
  socket?: WebSocket;
  retry?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  attempt: number;
}

function socketUrl({ origin, page, revision }: OwnerBootstrap) {
  const url = new URL(LIVE_PATH, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = new URLSearchParams({ page, revision }).toString();
  return url;
}

function liveMessage(value: unknown): LiveMessage | undefined {
  if (typeof value !== 'string') return;
  try {
    const message = JSON.parse(value) as LiveMessage | null;
    if (message?.event === 'heartbeat') return message;
    if (message?.event === 'revision' && typeof message.revision === 'string')
      return message;
    if (
      message?.event === 'snapshot' &&
      Number.isSafeInteger(message.version) &&
      typeof message.session?.ended === 'boolean' &&
      typeof message.session.instruction === 'string' &&
      Array.isArray(message.session.pending) &&
      Array.isArray(message.session.sent)
    )
      return message;
  } catch {
    // The next valid snapshot still describes the whole view.
  }
}

function terminal(error: unknown): error is RpcError {
  return (
    error instanceof RpcError &&
    ([401, 403, 410].includes(error.status ?? 0) ||
      (error.status === 404 && error.code === 'NOT_FOUND'))
  );
}

function retireSocket(runtime: Runtime, socket: WebSocket | undefined) {
  if (!socket || runtime.socket !== socket) return false;
  runtime.socket = undefined;
  clearTimeout(runtime.deadline);
  runtime.deadline = undefined;
  socket.close();
  return true;
}

function stop(runtime: Runtime, message: string) {
  if (runtime.connection() === 'stopped') return;
  runtime.connection.set('stopped');
  clearTimeout(runtime.retry);
  retireSocket(runtime, runtime.socket);
  runtime.error.set(message);
  runtime.finishOpening();
}

function receive(runtime: Runtime, next: OwnerSnapshot) {
  const current = runtime.snapshot();
  if (current && next.version <= current.version) return;
  const { ended, hasUnfinishedFeedback } = next.session;
  const isTerminal = ended && !hasUnfinishedFeedback;
  // A terminal write reply can explain a gone-session probe that arrived first.
  if (
    runtime.connection() === 'stopped' &&
    (!isTerminal || runtime.error() !== GONE)
  )
    return;
  runtime.accept(next);
  runtime.snapshot.set(next);
  if (ended) runtime.error.set(ENDED);
  if (isTerminal) stop(runtime, ENDED);
}

async function checkAccess(runtime: Runtime) {
  // A browser reports a refused WebSocket upgrade as an ordinary socket failure.
  try {
    const view = await runtime.client.view(
      {},
      { signal: AbortSignal.timeout(4000) },
    );
    if (view.session.ended) receive(runtime, view);
  } catch (cause) {
    if (terminal(cause))
      stop(runtime, cause.status === 404 ? GONE : errorMessage(cause));
  }
}

function reconnect(runtime: Runtime) {
  if (runtime.connection() === 'stopped') return;
  runtime.connection.set('reconnecting');
  runtime.finishOpening();
  const delay =
    RETRY_DELAYS[runtime.attempt++] ??
    10000 + Math.floor(Math.random() * 20001);
  runtime.retry = setTimeout(() => open(runtime), delay);
  checkAccess(runtime);
}

function expectLiveMessage(runtime: Runtime, socket: WebSocket) {
  clearTimeout(runtime.deadline);
  runtime.deadline = setTimeout(() => {
    // Retry even when the old socket cannot finish its close handshake.
    if (retireSocket(runtime, socket)) reconnect(runtime);
  }, LIVE_HEARTBEAT_MS * 2);
}

function onMessage(
  runtime: Runtime,
  socket: WebSocket,
  { data }: MessageEvent,
) {
  if (runtime.socket !== socket || runtime.connection() === 'stopped') return;
  const message = liveMessage(data);
  if (!message) return;
  if (message.event !== 'snapshot') {
    if (message.event === 'revision') runtime.revision.set(message.revision);
    if (runtime.connection() === 'connected')
      expectLiveMessage(runtime, socket);
    return;
  }
  if (message.serverVersion !== runtime.serverVersion)
    return stop(runtime, UPDATED);
  const { agent, canSend, version, session } = message;
  if (
    !(AGENT_STATES as readonly string[]).includes(agent) ||
    typeof canSend !== 'boolean' ||
    typeof session.hasUnfinishedFeedback !== 'boolean'
  )
    return;
  // Activity follows the socket order, even when a write reply is already newer.
  runtime.activity.set({ agent, canSend });
  receive(runtime, { version, session });
  if (runtime.connection() === 'stopped') return;
  runtime.attempt = 0;
  runtime.connection.set('connected');
  runtime.finishOpening();
  expectLiveMessage(runtime, socket);
}

function onClose(runtime: Runtime, socket: WebSocket, { code }: CloseEvent) {
  if (!retireSocket(runtime, socket)) return;
  if (code === 1008)
    stop(runtime, 'Session access refused. Open the private link again.');
  else reconnect(runtime);
}

/** Replace a pending retry with a connection attempt now. A failure continues the back-off. */
function retryNow(runtime: Runtime) {
  if (runtime.connection() !== 'reconnecting') return;
  clearTimeout(runtime.retry);
  runtime.retry = undefined;
  retireSocket(runtime, runtime.socket);
  open(runtime);
}

function open(runtime: Runtime) {
  try {
    const socket = new WebSocket(runtime.url, runtime.protocols);
    runtime.socket = socket;
    socket.onmessage = (event) => onMessage(runtime, socket, event);
    socket.onclose = (event) => onClose(runtime, socket, event);
    expectLiveMessage(runtime, socket);
  } catch {
    reconnect(runtime);
  }
}

/** Resolve to the reply or the failure message. */
async function performWrite<T extends OwnerSnapshot>(
  runtime: Runtime,
  request: (options: { signal: AbortSignal }) => Promise<T>,
) {
  runtime.error.set('');
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS);
  try {
    const reply = await request({ signal: controller.signal });
    receive(runtime, reply);
    return reply;
  } catch (cause) {
    const detail = errorMessage(cause);
    const message = controller.signal.aborted
      ? 'The request timed out.'
      : cause instanceof RpcError &&
          cause.status === 404 &&
          cause.code === 'NOT_FOUND'
        ? GONE
        : detail || 'The request failed.';
    if (cause instanceof RpcError && cause.code === 'ENDED') {
      runtime.error.set(message);
      checkAccess(runtime);
    } else if (terminal(cause) && runtime.connection() !== 'stopped')
      stop(runtime, message);
    return message;
  } finally {
    clearTimeout(deadline);
  }
}

/** Resolve to the reply or the failure message. */
function write<T extends OwnerSnapshot>(
  runtime: Runtime,
  request: Parameters<typeof performWrite<T>>[1],
): Promise<T | string> {
  const reason = writeBlock(runtime);
  if (reason) return Promise.resolve(reason);
  const writing = Promise.resolve()
    .then(() => performWrite(runtime, request))
    .finally(() => runtime.writing.set(undefined));
  runtime.writing.set(writing);
  return writing;
}

/** Write, show a failure as the session error, and resolve to whether the write succeeded. */
async function writeOrReport(
  runtime: Runtime,
  request: Parameters<typeof performWrite>[1],
) {
  const result = await write(runtime, request);
  if (typeof result !== 'string') return true;
  if (runtime.connection() !== 'stopped') runtime.error.set(result);
  return false;
}

export function ownerSession(
  bootstrap: OwnerBootstrap,
  key: string | null,
  accept: Runtime['accept'],
) {
  const { origin, serverVersion } = bootstrap;
  const client = createOwnerClient(origin, key ?? '');
  const writing = signal<Promise<OwnerSnapshot | string> | undefined>(
    undefined,
  );
  const opening = Promise.withResolvers<void>();
  const runtime: Runtime = {
    client,
    url: socketUrl(bootstrap),
    protocols: [LIVE_PROTOCOL, LIVE_KEY_PREFIX + key],
    serverVersion,
    connection: signal('connecting'),
    snapshot: signal(undefined),
    activity: signal(undefined),
    revision: signal(bootstrap.revision),
    error: signal(''),
    writing,
    finishOpening: opening.resolve,
    busy: () => !!writing(),
    accept,
    attempt: 0,
  };
  if (key) open(runtime);
  else stop(runtime, 'Open the private Humagent link to connect.');

  return {
    connection: runtime.connection,
    opened: opening.promise,
    snapshot: runtime.snapshot,
    activity: runtime.activity,
    revision: runtime.revision,
    busy: runtime.busy,
    writing: runtime.writing,
    error: runtime.error,
    retry: () => retryNow(runtime),
    /** Resolve to the ID of the new review, or reject with the failure message. */
    async saveDraft(input: Input<'saveDraft'>) {
      const reply = await write(runtime, (options) =>
        client.saveDraft(input, options),
      );
      if (typeof reply === 'string') throw new Error(reply);
      return reply.reviewId;
    },
    editDraft: (input: Input<'editDraft'>) =>
      writeOrReport(runtime, (options) => client.editDraft(input, options)),
    removeDraft: (id: string) =>
      writeOrReport(runtime, (options) => client.removeDraft({ id }, options)),
    setInstruction: (instruction: string) =>
      writeOrReport(runtime, (options) =>
        client.setInstruction({ instruction }, options),
      ),
    send: (input: Input<'send'>) =>
      writeOrReport(runtime, (options) => client.send(input, options)),
    endSession: () =>
      writeOrReport(runtime, (options) =>
        client.endSession({ discard: true }, options),
      ),
  };
}

export type OwnerSession = ReturnType<typeof ownerSession>;

export type OwnerState = Pick<
  OwnerSession,
  'connection' | 'snapshot' | 'activity' | 'busy' | 'error'
>;

export function writeBlock(session: OwnerState, allowBusy = false) {
  const connection = session.connection();
  if (connection === 'stopped') return session.error() || 'Disconnected.';
  if (session.snapshot()?.session.ended) return ENDED;
  if (session.busy() && !allowBusy) return 'Another write is in progress.';
  if (connection !== 'connected') return 'Reconnect before trying again.';
}
