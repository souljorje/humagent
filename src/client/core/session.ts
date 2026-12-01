import { type Client, createClient, type Input, RpcError } from '@/protocol';
import {
  LIVE_HEARTBEAT_MS,
  LIVE_KEY_PREFIX,
  LIVE_PATH,
  LIVE_PROTOCOL,
  type LiveMessage,
  type OwnerSnapshot,
} from '@/protocol/contracts';
import { errorMessage } from '@/shared/errors';
import { type Signal, signal } from '@/shared/signal';

export type Connection =
  'connecting' | 'connected' | 'reconnecting' | 'stopped';

const RETRY_DELAYS = [1000, 2000, 5000, 10000];
const WRITE_TIMEOUT_MS = 10000;

interface Runtime {
  readonly client: Client;
  readonly url: URL;
  readonly protocols: string[];
  readonly connection: Signal<Connection>;
  readonly snapshot: Signal<OwnerSnapshot | undefined>;
  readonly error: Signal<string>;
  readonly writing: Signal<Promise<string | undefined> | undefined>;
  readonly busy: () => boolean;
  readonly accept: (snapshot: OwnerSnapshot) => void;
  socket?: WebSocket;
  retry?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  attempt: number;
}

function socketUrl(origin: string) {
  const url = new URL(LIVE_PATH, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}

function liveMessage(value: unknown): LiveMessage | undefined {
  if (typeof value !== 'string') return;
  try {
    const message = JSON.parse(value) as LiveMessage | null;
    if (message?.event === 'heartbeat') return message;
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

function terminal(error: unknown) {
  return (
    error instanceof RpcError &&
    [401, 403, 404, 410].includes(error.status ?? 0)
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
}

function receive(runtime: Runtime, next: OwnerSnapshot) {
  if (runtime.connection() === 'stopped') return;
  const current = runtime.snapshot();
  if (current && next.version <= current.version) return;
  runtime.accept(next);
  runtime.snapshot.set(next);
  if (!next.session.ended) return;
  if (next.session.sent.length) runtime.error.set('Session ended.');
  else stop(runtime, 'Session ended.');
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
    if (terminal(cause)) stop(runtime, errorMessage(cause));
  }
}

function reconnect(runtime: Runtime) {
  if (runtime.connection() === 'stopped') return;
  runtime.connection.set('reconnecting');
  const delay =
    RETRY_DELAYS[runtime.attempt++] ??
    10000 + Math.floor(Math.random() * 20001);
  runtime.retry = setTimeout(() => open(runtime), delay);
  void checkAccess(runtime);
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
  if (message.event === 'heartbeat') {
    if (runtime.connection() === 'connected')
      expectLiveMessage(runtime, socket);
    return;
  }
  receive(runtime, { version: message.version, session: message.session });
  if (runtime.connection() === 'stopped') return;
  runtime.attempt = 0;
  runtime.connection.set('connected');
  expectLiveMessage(runtime, socket);
}

function onClose(runtime: Runtime, socket: WebSocket, { code }: CloseEvent) {
  if (!retireSocket(runtime, socket)) return;
  if (code === 1008)
    stop(runtime, 'Session access refused. Open the private link again.');
  else reconnect(runtime);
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

/** Resolve to the failure message, or to nothing on success. */
async function performWrite(
  runtime: Runtime,
  request: (options: { signal: AbortSignal }) => Promise<OwnerSnapshot>,
) {
  runtime.error.set('');
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS);
  try {
    receive(runtime, await request({ signal: controller.signal }));
  } catch (cause) {
    const message = controller.signal.aborted
      ? 'The request timed out.'
      : errorMessage(cause) || 'The request failed.';
    if (cause instanceof RpcError && cause.code === 'ENDED') {
      runtime.error.set(message);
      void checkAccess(runtime);
    } else if (terminal(cause) && runtime.connection() !== 'stopped')
      stop(runtime, message);
    return message;
  } finally {
    clearTimeout(deadline);
  }
}

/** Resolve to the failure message, or to nothing on success. */
function write(
  runtime: Runtime,
  request: Parameters<typeof performWrite>[1],
): Promise<string | undefined> {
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
  const message = await write(runtime, request);
  if (message) runtime.error.set(message);
  return !message;
}

export function ownerSession(
  origin: string,
  key: string | null,
  accept: Runtime['accept'],
) {
  const client = createClient({
    origin,
    auth: { role: 'owner', key: key ?? '' },
  });
  const writing = signal<Promise<string | undefined> | undefined>(undefined);
  const runtime: Runtime = {
    client,
    url: socketUrl(origin),
    protocols: [LIVE_PROTOCOL, LIVE_KEY_PREFIX + key],
    connection: signal('connecting'),
    snapshot: signal(undefined),
    error: signal(''),
    writing,
    busy: () => !!writing(),
    accept,
    attempt: 0,
  };
  if (key) open(runtime);
  else stop(runtime, 'Open the private Humagent link to connect.');

  return {
    connection: runtime.connection,
    snapshot: runtime.snapshot,
    busy: runtime.busy,
    writing: runtime.writing,
    error: runtime.error,
    /** Resolve to the failure message, or to nothing on success. */
    saveDraft: (input: Input<'saveDraft'>) =>
      write(runtime, (options) => client.saveDraft(input, options)),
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
  };
}

export type OwnerSession = ReturnType<typeof ownerSession>;

export type OwnerState = Pick<
  OwnerSession,
  'connection' | 'snapshot' | 'busy' | 'error'
>;

export function writeBlock(session: OwnerState, allowBusy = false) {
  const connection = session.connection();
  if (connection === 'stopped') return session.error() || 'Disconnected.';
  if (session.snapshot()?.session.ended) return 'Session ended.';
  if (session.busy() && !allowBusy) return 'Another write is in progress.';
  if (connection !== 'connected') return 'Reconnect before trying again.';
}

export function refuseWrite(session: OwnerState) {
  const reason = writeBlock(session);
  if (!reason) return false;
  session.error.set(reason);
  return true;
}
