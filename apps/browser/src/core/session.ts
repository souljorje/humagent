import type { OwnerInput } from '@humagent/contracts/capabilities';
import type {
  OwnerActivity,
  OwnerBootstrap,
  OwnerSnapshot,
  WatchMessage,
} from '@humagent/contracts/wire';
import {
  HEARTBEAT_INTERVAL_MS,
  OWNER_POLICY_CLOSE,
  WATCH_KEY_PREFIX,
  WATCH_PATH,
  WATCH_PROTOCOL,
} from '@humagent/contracts/wire';
import {
  createOwnerClient,
  type OwnerClient,
} from '@humagent/rpc-client/owner';
import {
  createORPCErrorFromJson,
  type InferClientError,
  ORPCError,
  rpcStatus,
  safe,
  type SafeResult,
} from '@humagent/rpc-client/result';
import {
  AGENT_STATES,
  errorMessage,
  FEEDBACK_MODES,
  OperationError,
} from '@humagent/shared';

import { type Signal, signal } from '#browser/signal';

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
const CHANGED_IN_ANOTHER_TAB = 'Changed in another tab';
const RECONNECT = 'Reconnect before trying again.';

interface OwnerConnection {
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
  const url = new URL(WATCH_PATH, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = new URLSearchParams({ page, revision }).toString();
  return url;
}

function watchMessage(value: unknown): WatchMessage | undefined {
  if (typeof value !== 'string') return;
  try {
    const message = JSON.parse(value) as WatchMessage | null;
    if (message?.event === 'heartbeat') return message;
    if (message?.event === 'revision' && typeof message.revision === 'string')
      return message;
    if (
      message?.event === 'snapshot' &&
      Number.isSafeInteger(message.version) &&
      typeof message.artifact?.id === 'string' &&
      typeof message.artifact.instruction === 'string' &&
      Array.isArray(message.artifact.drafts) &&
      Array.isArray(message.artifact.reviews)
    )
      return message;
  } catch {
    // The next valid snapshot still describes the whole view.
  }
}

type OwnerError = InferClientError<OwnerClient>;

function missingArtifactError({
  definedError,
}: SafeResult<unknown, OwnerError>) {
  if (definedError?.code === 'NOT_FOUND' && rpcStatus(definedError) === 404)
    return definedError;
}

function terminalMessage(reply: SafeResult<unknown, OwnerError>) {
  if (missingArtifactError(reply)) return GONE;
  const { error } = reply;
  const status = rpcStatus(error);
  if (status === 401 || status === 403) return errorMessage(error);
}

function retireSocket(
  ownerConnection: OwnerConnection,
  socket: WebSocket | undefined,
) {
  if (!socket || ownerConnection.socket !== socket) return false;
  ownerConnection.socket = undefined;
  clearTimeout(ownerConnection.deadline);
  ownerConnection.deadline = undefined;
  socket.close();
  return true;
}

function stop(ownerConnection: OwnerConnection, message: string) {
  if (ownerConnection.connection() === 'stopped') return;
  ownerConnection.connection.set('stopped');
  clearTimeout(ownerConnection.retry);
  retireSocket(ownerConnection, ownerConnection.socket);
  ownerConnection.error.set(message);
  ownerConnection.finishOpening();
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

function setFeedbackMode(ownerConnection: OwnerConnection, mode: FeedbackMode) {
  const artifact = ownerConnection.snapshot()?.artifact.id;
  if (!artifact) return;
  ownerConnection.feedbackMode.set(mode);
  try {
    localStorage.setItem(feedbackModeKey(artifact), mode);
  } catch {
    // Keep this tab's choice when storage is unavailable.
  }
}

function receive(ownerConnection: OwnerConnection, next: OwnerSnapshot) {
  const current = ownerConnection.snapshot();
  if (current && next.version <= current.version) return;
  if (ownerConnection.connection() === 'stopped') return;
  if (current?.artifact.id !== next.artifact.id)
    ownerConnection.feedbackMode.set(readFeedbackMode(next.artifact.id));
  ownerConnection.accept(next);
  ownerConnection.snapshot.set(next);
}

async function checkAccess(ownerConnection: OwnerConnection) {
  // A browser reports a refused WebSocket upgrade as an ordinary socket failure.
  const reply = await safe(
    ownerConnection.client.view({}, { signal: AbortSignal.timeout(4000) }),
  );
  const message = terminalMessage(reply);
  if (message) stop(ownerConnection, message);
}

function reconnect(ownerConnection: OwnerConnection) {
  if (ownerConnection.connection() === 'stopped') return;
  ownerConnection.connection.set('reconnecting');
  ownerConnection.finishOpening();
  const delay =
    RETRY_DELAYS[ownerConnection.attempt++] ??
    10000 + Math.floor(Math.random() * 20001);
  ownerConnection.retry = setTimeout(() => open(ownerConnection), delay);
  checkAccess(ownerConnection);
}

function expectWatchMessage(
  ownerConnection: OwnerConnection,
  socket: WebSocket,
) {
  clearTimeout(ownerConnection.deadline);
  ownerConnection.deadline = setTimeout(() => {
    // Retry even when the old socket cannot finish its close handshake.
    if (retireSocket(ownerConnection, socket)) reconnect(ownerConnection);
  }, HEARTBEAT_INTERVAL_MS * 2);
}

function onMessage(
  ownerConnection: OwnerConnection,
  socket: WebSocket,
  { data }: MessageEvent,
) {
  if (
    ownerConnection.socket !== socket ||
    ownerConnection.connection() === 'stopped'
  )
    return;
  const message = watchMessage(data);
  if (!message) return;
  if (message.event !== 'snapshot') {
    if (message.event === 'revision')
      ownerConnection.revision.set(message.revision);
    if (ownerConnection.connection() === 'connected')
      expectWatchMessage(ownerConnection, socket);
    return;
  }
  if (message.serverVersion !== ownerConnection.serverVersion)
    return stop(ownerConnection, UPDATED);
  const { agent, version, artifact } = message;
  if (!(AGENT_STATES as readonly string[]).includes(agent)) return;
  ownerConnection.activity.set({ agent });
  receive(ownerConnection, { version, artifact });
  if (ownerConnection.connection() === 'stopped') return;
  ownerConnection.attempt = 0;
  ownerConnection.connection.set('connected');
  ownerConnection.finishOpening();
  expectWatchMessage(ownerConnection, socket);
}

function onClose(
  ownerConnection: OwnerConnection,
  socket: WebSocket,
  { code }: CloseEvent,
) {
  if (!retireSocket(ownerConnection, socket)) return;
  if (code === OWNER_POLICY_CLOSE)
    stop(
      ownerConnection,
      'Session access refused. Open the private link again.',
    );
  else reconnect(ownerConnection);
}

/** Replace a pending retry with a connection attempt now. A failure continues the back-off. */
function retryNow(ownerConnection: OwnerConnection) {
  if (ownerConnection.connection() !== 'reconnecting') return;
  clearTimeout(ownerConnection.retry);
  ownerConnection.retry = undefined;
  retireSocket(ownerConnection, ownerConnection.socket);
  open(ownerConnection);
}

function open(ownerConnection: OwnerConnection) {
  try {
    const socket = new WebSocket(
      ownerConnection.url,
      ownerConnection.protocols,
    );
    ownerConnection.socket = socket;
    socket.onmessage = (event) => onMessage(ownerConnection, socket, event);
    socket.onclose = (event) => onClose(ownerConnection, socket, event);
    expectWatchMessage(ownerConnection, socket);
  } catch {
    reconnect(ownerConnection);
  }
}

type Request<T, E = OwnerError> = (options: {
  signal: AbortSignal;
}) => Promise<SafeResult<T, E>>;
type KeepIntent<T> = (intent: T | undefined) => void;

async function performRequest<T, E extends OwnerError>(
  ownerConnection: OwnerConnection,
  request: Request<T, E>,
) {
  const reason = accessError(ownerConnection);
  if (reason) throw reason;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS);
  try {
    const reply = await request({ signal: controller.signal });
    if (!reply.isSuccess) {
      const message = terminalMessage(reply);
      if (message) stop(ownerConnection, message);
      if (rpcStatus(reply.error) === undefined && controller.signal.aborted)
        throw new OperationError('TIMEOUT', 'The request timed out.');
      if (!(
        reply.error instanceof ORPCError ||
        reply.error instanceof OperationError
      ))
        throw new OperationError(
          'REQUEST_FAILED',
          errorMessage(reply.error) || 'The request failed.',
        );
    }
    return reply;
  } finally {
    clearTimeout(deadline);
  }
}

function enqueue<T>(ownerConnection: OwnerConnection, run: () => Promise<T>) {
  if (ownerConnection.connection() === 'connected')
    ownerConnection.error.set('');
  const result = ownerConnection.tail.then(run);
  ownerConnection.tail = result.then(
    () => {},
    () => {},
  );
  return result;
}

function replyValue<T>(reply: SafeResult<T, OwnerError>) {
  if (reply.isSuccess) return reply.data;
  const missing = missingArtifactError(reply);
  if (missing)
    throw createORPCErrorFromJson(
      { ...missing.toJSON(), message: GONE },
      { cause: missing.cause },
    );
  throw reply.error;
}

function acceptResult<T extends OwnerSnapshot>(
  ownerConnection: OwnerConnection,
  result: SafeResult<T, OwnerError>,
) {
  const reply = replyValue(result);
  receive(ownerConnection, reply);
  return reply;
}

function write<T extends OwnerSnapshot>(
  ownerConnection: OwnerConnection,
  request: Request<T>,
) {
  return enqueue(ownerConnection, async () =>
    acceptResult(
      ownerConnection,
      await performRequest(ownerConnection, request),
    ),
  );
}

class StaleDraftError extends Error {}

export function staleDraft(cause: unknown) {
  return cause instanceof StaleDraftError;
}

type DraftError = InferClientError<
  OwnerClient['saveDraft' | 'removeDraft' | 'setInstruction']
>;

function writeDraft<T extends OwnerSnapshot>(
  connection: OwnerConnection,
  request: Request<T, DraftError>,
  current?: () => boolean,
) {
  return enqueue(connection, async () => {
    if (current && !current()) return;
    const reply = await performRequest(connection, request);
    const code = reply.definedError?.code;
    if (code !== 'STALE_DRAFT' && code !== 'STALE_INSTRUCTION')
      return acceptResult(connection, reply);
    try {
      const refresh = await performRequest(connection, (options) =>
        safe(connection.client.view({}, options)),
      );
      acceptResult(connection, refresh);
    } catch {
      // A failed refresh leaves the next snapshot to the connection.
    }
    throw new StaleDraftError(CHANGED_IN_ANOTHER_TAB, {
      cause: reply.definedError,
    });
  });
}

function writeIntent<I, T extends OwnerSnapshot, E extends OwnerError>(
  ownerConnection: OwnerConnection,
  input: I,
  keep: KeepIntent<I>,
  request: Request<T, E>,
  check?: () => void,
) {
  return enqueue(ownerConnection, async () => {
    check?.();
    keep(input);
    const reply = await performRequest(ownerConnection, request);
    const status = rpcStatus(reply.error);
    if (reply.isSuccess || (status !== undefined && status < 500))
      keep(undefined);
    return acceptResult(ownerConnection, reply);
  });
}

export function ownerSession(
  bootstrap: OwnerBootstrap,
  key: string | null,
  accept: OwnerConnection['accept'],
) {
  const { origin, serverVersion } = bootstrap;
  const client = createOwnerClient(origin, key ?? '');
  const opening = Promise.withResolvers<void>();
  const ownerConnection: OwnerConnection = {
    client,
    url: socketUrl(bootstrap),
    protocols: [WATCH_PROTOCOL, WATCH_KEY_PREFIX + key],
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
  if (key) open(ownerConnection);
  else stop(ownerConnection, 'Open the private Humagent link to connect.');

  return {
    connection: ownerConnection.connection,
    opened: opening.promise,
    snapshot: ownerConnection.snapshot,
    activity: ownerConnection.activity,
    feedbackMode: () => ownerConnection.feedbackMode(),
    revision: ownerConnection.revision,
    error: ownerConnection.error,
    retry: () => retryNow(ownerConnection),
    view: () =>
      write(ownerConnection, (options) => safe(client.view({}, options))),
    findConfirmation: async (operation: string) =>
      replyValue(
        await performRequest(ownerConnection, (options) =>
          safe(client.findConfirmation({ operation }, options)),
        ),
      ),
    saveDraft: (input: () => OwnerInput<'saveDraft'>, current: () => boolean) =>
      writeDraft(
        ownerConnection,
        (options) => safe(client.saveDraft(input(), options)),
        current,
      ),
    confirm: (
      input: OwnerInput<'confirm'>,
      keep: KeepIntent<OwnerInput<'confirm'>>,
      check: () => void,
    ) =>
      writeIntent(
        ownerConnection,
        input,
        keep,
        (options) => safe(client.confirm(input, options)),
        check,
      ),
    reply: (
      input: OwnerInput<'reply'>,
      keep: KeepIntent<OwnerInput<'reply'>>,
      check: () => void,
    ) =>
      writeIntent(
        ownerConnection,
        input,
        keep,
        (options) => safe(client.reply(input, options)),
        check,
      ),
    withdraw: (input: OwnerInput<'withdraw'>) =>
      write(ownerConnection, (options) =>
        safe(client.withdraw(input, options)),
      ),
    setFeedbackMode: (mode: FeedbackMode) =>
      setFeedbackMode(ownerConnection, mode),
    removeDraft: (input: OwnerInput<'removeDraft'>) =>
      writeDraft(ownerConnection, (options) =>
        safe(client.removeDraft(input, options)),
      ),
    setInstruction: (
      input: OwnerInput<'setInstruction'>,
      current: () => boolean,
    ) =>
      writeDraft(
        ownerConnection,
        (options) => safe(client.setInstruction(input, options)),
        () => {
          const artifact = ownerConnection.snapshot()?.artifact;
          return (
            current() &&
            (input.instruction !== artifact?.instruction ||
              input.instructionVersion !== artifact.instructionVersion)
          );
        },
      ),
    send: (input: OwnerInput<'send'>, keep: KeepIntent<OwnerInput<'send'>>) =>
      writeIntent(ownerConnection, input, keep, (options) =>
        safe(client.send(input, options)),
      ),
    clearCompleted: () =>
      write(ownerConnection, (options) =>
        safe(client.clearCompleted({}, options)),
      ),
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
