import { createOwnerClient, type OwnerClient } from '@humagent/client/owner';
import type { OwnerInput } from '@humagent/contracts/operations';
import type {
  LiveMessage,
  OwnerActivity,
  OwnerBootstrap,
  OwnerSnapshot,
} from '@humagent/contracts/wire';
import {
  LIVE_HEARTBEAT_MS,
  LIVE_KEY_PREFIX,
  LIVE_PATH,
  LIVE_PROTOCOL,
  OWNER_POLICY_CLOSE,
} from '@humagent/contracts/wire';
import {
  AGENT_STATES,
  errorMessage,
  FEEDBACK_MODES,
  OperationError,
} from '@humagent/shared';

import { type Signal, signal } from '#workspace/signal';

export type Connection =
  'connecting' | 'connected' | 'reconnecting' | 'stopped';

const [COLLECT, LIVE] = FEEDBACK_MODES;
type FeedbackMode = (typeof FEEDBACK_MODES)[number];

const RETRY_DELAYS = [1000, 2000, 5000, 10000];
const WRITE_TIMEOUT_MS = 10000;
const UPDATED = 'Humagent was updated. Reload the page.';
const GONE = 'This session no longer exists.';
export const EXPIRED_INTENT =
  'The previous request expired. Check the feedback before trying again.';
const RECONNECT = 'Reconnect before trying again.';

interface Runtime {
  readonly client: OwnerClient;
  readonly url: URL;
  readonly protocols: string[];
  /** The server version that served this page. */
  readonly serverVersion: string;
  readonly connection: Signal<Connection>;
  readonly snapshot: Signal<OwnerSnapshot | undefined>;
  readonly activity: Signal<OwnerActivity | undefined>;
  readonly feedbackMode: Signal<FeedbackMode>;
  /** The latest source revision of this page that the server reported. */
  readonly revision: Signal<string>;
  readonly error: Signal<string>;
  readonly finishOpening: () => void;
  readonly accept: (snapshot: OwnerSnapshot) => void;
  tail: Promise<void>;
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
      typeof message.artifact?.id === 'string' &&
      typeof message.artifact.instruction === 'string' &&
      Array.isArray(message.artifact.pending) &&
      Array.isArray(message.artifact.sent)
    )
      return message;
  } catch {
    // The next valid snapshot still describes the whole view.
  }
}

function terminal(error: unknown): error is OperationError {
  return (
    error instanceof OperationError &&
    ([401, 403].includes(error.status ?? 0) ||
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

function feedbackModeKey(artifact: string) {
  return 'humagent.mode.' + artifact;
}

function readFeedbackMode(artifact: string): FeedbackMode {
  try {
    if (localStorage.getItem(feedbackModeKey(artifact)) === LIVE) return LIVE;
  } catch {
    // Storage can be unavailable on the session origin.
  }
  return COLLECT;
}

function setFeedbackMode(runtime: Runtime, mode: FeedbackMode) {
  const artifact = runtime.snapshot()?.artifact.id;
  if (!artifact) return;
  runtime.feedbackMode.set(mode);
  try {
    localStorage.setItem(feedbackModeKey(artifact), mode);
  } catch {
    // Keep this tab's choice when storage is unavailable.
  }
}

function receive(runtime: Runtime, next: OwnerSnapshot) {
  const current = runtime.snapshot();
  if (current && next.version <= current.version) return;
  if (runtime.connection() === 'stopped') return;
  if (current?.artifact.id !== next.artifact.id)
    runtime.feedbackMode.set(readFeedbackMode(next.artifact.id));
  runtime.accept(next);
  runtime.snapshot.set(next);
}

async function checkAccess(runtime: Runtime) {
  // A browser reports a refused WebSocket upgrade as an ordinary socket failure.
  try {
    await runtime.client.view({}, { signal: AbortSignal.timeout(4000) });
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
  const { agent, version, artifact } = message;
  if (!(AGENT_STATES as readonly string[]).includes(agent)) return;
  runtime.activity.set({ agent });
  receive(runtime, { version, artifact });
  if (runtime.connection() === 'stopped') return;
  runtime.attempt = 0;
  runtime.connection.set('connected');
  runtime.finishOpening();
  expectLiveMessage(runtime, socket);
}

function onClose(runtime: Runtime, socket: WebSocket, { code }: CloseEvent) {
  if (!retireSocket(runtime, socket)) return;
  if (code === OWNER_POLICY_CLOSE)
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

type Request<T> = (options: { signal: AbortSignal }) => Promise<T>;
type KeepIntent<T> = (intent: T | undefined) => void;

async function uncertainWrite<I, T>(
  input: I,
  keep: KeepIntent<I>,
  request: () => Promise<T>,
) {
  keep(input);
  try {
    const reply = await request();
    keep(undefined);
    return reply;
  } catch (error) {
    if (
      error instanceof OperationError &&
      error.status !== undefined &&
      error.status < 500
    )
      keep(undefined);
    throw error;
  }
}

function requestError(cause: unknown, timedOut: boolean) {
  if (cause instanceof OperationError) {
    if (cause.status === 404 && cause.code === 'NOT_FOUND')
      return Object.assign(new OperationError(cause.code, GONE, cause.data), {
        status: cause.status,
      });
    if (cause.status !== undefined || !timedOut) return cause;
  }
  if (timedOut) return new OperationError('TIMEOUT', 'The request timed out.');
  return new OperationError(
    'REQUEST_FAILED',
    errorMessage(cause) || 'The request failed.',
  );
}

async function performRequest<T extends OwnerSnapshot>(
  runtime: Runtime,
  request: Request<T>,
) {
  const reason = accessError(runtime);
  if (reason) throw reason;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS);
  try {
    return await request({ signal: controller.signal });
  } catch (cause) {
    const error = requestError(cause, controller.signal.aborted);
    if (terminal(error)) stop(runtime, error.message);
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

function enqueue<T>(runtime: Runtime, run: () => Promise<T>) {
  if (runtime.connection() === 'connected') runtime.error.set('');
  const result = runtime.tail.then(run);
  runtime.tail = result.then(
    () => {},
    () => {},
  );
  return result;
}

async function acceptReply<T extends OwnerSnapshot>(
  runtime: Runtime,
  request: Promise<T>,
) {
  const reply = await request;
  receive(runtime, reply);
  return reply;
}

function write<T extends OwnerSnapshot>(runtime: Runtime, request: Request<T>) {
  return enqueue(runtime, () =>
    acceptReply(runtime, performRequest(runtime, request)),
  );
}

function writeIntent<I, T extends OwnerSnapshot>(
  runtime: Runtime,
  input: I,
  keep: KeepIntent<I>,
  request: Request<T>,
  check?: () => void,
) {
  return enqueue(runtime, () => {
    check?.();
    return acceptReply(
      runtime,
      uncertainWrite(input, keep, () => performRequest(runtime, request)),
    );
  });
}

export function ownerSession(
  bootstrap: OwnerBootstrap,
  key: string | null,
  accept: Runtime['accept'],
) {
  const { origin, serverVersion } = bootstrap;
  const client = createOwnerClient(origin, key ?? '');
  const opening = Promise.withResolvers<void>();
  const runtime: Runtime = {
    client,
    url: socketUrl(bootstrap),
    protocols: [LIVE_PROTOCOL, LIVE_KEY_PREFIX + key],
    serverVersion,
    connection: signal('connecting'),
    snapshot: signal(undefined),
    activity: signal(undefined),
    feedbackMode: signal(COLLECT),
    revision: signal(bootstrap.revision),
    error: signal(''),
    finishOpening: opening.resolve,
    accept,
    tail: Promise.resolve(),
    attempt: 0,
  };
  if (key) open(runtime);
  else stop(runtime, 'Open the private Humagent link to connect.');

  return {
    connection: runtime.connection,
    opened: opening.promise,
    snapshot: runtime.snapshot,
    activity: runtime.activity,
    feedbackMode: () => runtime.feedbackMode(),
    revision: runtime.revision,
    error: runtime.error,
    retry: () => retryNow(runtime),
    view: () => write(runtime, (options) => client.view({}, options)),
    saveDraft: (input: OwnerInput<'saveDraft'>, current: () => boolean) =>
      enqueue(runtime, async () => {
        if (!current()) return;
        return acceptReply(
          runtime,
          performRequest(runtime, (options) =>
            client.saveDraft(input, options),
          ),
        );
      }),
    confirm: (
      input: OwnerInput<'confirm'>,
      keep: KeepIntent<OwnerInput<'confirm'>>,
      check: () => void,
    ) =>
      writeIntent(
        runtime,
        input,
        keep,
        (options) => client.confirm(input, options),
        check,
      ),
    reply: (
      input: OwnerInput<'reply'>,
      keep: KeepIntent<OwnerInput<'reply'>>,
      check: () => void,
    ) =>
      writeIntent(
        runtime,
        input,
        keep,
        (options) => client.reply(input, options),
        check,
      ),
    withdraw: (input: OwnerInput<'withdraw'>) =>
      write(runtime, (options) => client.withdraw(input, options)),
    setFeedbackMode: (mode: FeedbackMode) => setFeedbackMode(runtime, mode),
    removeDraft: (id: string) =>
      write(runtime, (options) => client.removeDraft({ id }, options)),
    setInstruction: (instruction: string, current: () => boolean) =>
      enqueue(runtime, async () => {
        if (
          !current() ||
          instruction === (runtime.snapshot()?.artifact.instruction ?? '')
        )
          return;
        return acceptReply(
          runtime,
          performRequest(runtime, (options) =>
            client.setInstruction({ instruction }, options),
          ),
        );
      }),
    send: (input: OwnerInput<'send'>, keep: KeepIntent<OwnerInput<'send'>>) =>
      writeIntent(runtime, input, keep, (options) =>
        client.send(input, options),
      ),
    clearCompleted: () =>
      write(runtime, (options) => client.clearCompleted({}, options)),
  };
}

export type OwnerSession = ReturnType<typeof ownerSession>;

export type OwnerState = Pick<
  OwnerSession,
  'connection' | 'snapshot' | 'activity' | 'feedbackMode' | 'error'
>;

function accessError(session: OwnerState) {
  const connection = session.connection();
  if (connection === 'stopped')
    return new OperationError(
      'DISCONNECTED',
      session.error() || 'Disconnected.',
    );
  if (connection !== 'connected')
    return new OperationError('DISCONNECTED', RECONNECT);
}

export function writeBlock(session: OwnerState) {
  return accessError(session)?.message;
}

export function showWriteError(session: OwnerState, cause: unknown) {
  if (session.connection() !== 'stopped')
    session.error.set(errorMessage(cause));
}
