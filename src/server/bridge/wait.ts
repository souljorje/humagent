import path from 'node:path';
import {
  encodeWaitFrame,
  WAIT_CONTENT_TYPE,
  type Input,
  type OpenedSession,
  type WaitResult,
} from '@/protocol';
import { ensure, Failure } from '@/shared/validate';
import {
  agentStatus,
  change,
  deliver,
  openedSession,
  pageServer,
  reserve,
  type Runtime,
} from '@/server/runtime';
import { isUrl, sourceOf } from '@/server/pages/sources';
import { openSession } from '@/server/sessions/store';
import { noStore } from '@/server/assets';
import { failure } from './http';

interface Wait {
  readonly opened?: OpenedSession;
  readonly result: Promise<WaitResult>;
}
const BEAT = new Uint8Array([10]);
const HEARTBEAT_MS = 5000;

function receiptSession(runtime: Runtime, source: string, receipt: string) {
  return runtime.store.sessions
    .values()
    .find(
      ({ source: saved, receipt: current, completedReceipts }) =>
        saved.value === source &&
        (current?.id === receipt || completedReceipts.includes(receipt)),
    );
}

async function resolveSession(
  runtime: Runtime,
  input: Input<'wait'>,
  signal: AbortSignal,
) {
  const { source, done, network } = input;
  const value = isUrl(source) ? source : path.resolve(source);
  // A receipt remains completable after its source is deleted.
  const recorded = done ? receiptSession(runtime, value, done) : undefined;
  if (recorded?.ended) return recorded;
  const canonical = await sourceOf(value, runtime.directory, network).catch(
    (error) => {
      if (recorded && error instanceof Failure && error.code === 'NOT_FOUND')
        return recorded.source;
      throw error;
    },
  );
  ensure(
    !runtime.closing && !signal.aborted,
    'Wait was interrupted',
    'INTERRUPTED',
    503,
  );
  if (done) {
    const matching = recorded ?? receiptSession(runtime, canonical.value, done);
    ensure(
      matching,
      'Receipt is unknown or superseded for this source',
      'STALE_RECEIPT',
      409,
    );
    return matching;
  }
  return openSession(runtime.store, canonical, !input.openOnly);
}

function resultOf(result: WaitResult): Wait {
  return { result: Promise.resolve(result) };
}

async function prepare(
  runtime: Runtime,
  input: Input<'wait'>,
  signal: AbortSignal,
): Promise<Wait> {
  const resolved = await resolveSession(runtime, input, signal);
  const id = resolved.id;
  if (runtime.closing || signal.aborted)
    return resultOf({ status: 'interrupted', session: id });
  ensure(
    !runtime.waiting.has(id),
    'Another agent is already waiting',
    'LISTENER_ACTIVE',
    409,
  );
  const session = runtime.store.sessions.get(id);
  if (!session) return resultOf({ status: 'ended', session: id });
  if (input.done && session.ended) {
    change(runtime, session, {
      type: 'complete',
      role: 'agent',
      receipt: input.done,
    });
    return resultOf({ status: 'ended', session: id });
  }

  const page = await pageServer(runtime, session);
  if (runtime.closing || signal.aborted)
    return resultOf({ status: 'interrupted', session: id });
  // Check ownership again after opening the listener, before applying the receipt or taking feedback.
  ensure(
    !runtime.waiting.has(id),
    'Another agent is already waiting',
    'LISTENER_ACTIVE',
    409,
  );
  let current = runtime.store.sessions.get(id);
  if (!current || (current.ended && !session.ended && !input.done))
    return resultOf({ status: 'ended', session: id });
  if (input.done) {
    const completed = change(runtime, current, {
      type: 'complete',
      role: 'agent',
      receipt: input.done,
    });
    if (current.ended) return resultOf({ status: 'ended', session: id });
    current = completed.session!;
  }
  const opened = openedSession(current, page);
  if (input.openOnly)
    return {
      opened,
      result: Promise.resolve({
        ...(input.done ? agentStatus(runtime, current) : {}),
        ...opened,
      }),
    };

  const waiter = reserve(runtime, id, signal);
  if (current.feedback.length) deliver(runtime, current);
  return { opened, result: waiter.promise };
}

async function stream(
  wait: Wait,
  stopped: AbortSignal,
  controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>,
) {
  if (wait.opened)
    controller.enqueue(encodeWaitFrame({ event: 'opened', ...wait.opened }));
  const beat = setInterval(() => {
    if (!stopped.aborted && (controller.desiredSize ?? 0) > 0)
      controller.enqueue(BEAT);
  }, HEARTBEAT_MS);
  try {
    const frame = await wait.result.then(
      (result) => encodeWaitFrame({ event: 'result', result }),
      (error: unknown) =>
        encodeWaitFrame({ event: 'error', ...failure(error) }),
    );
    if (!stopped.aborted) {
      controller.enqueue(frame);
      controller.close();
    }
  } finally {
    clearInterval(beat);
  }
}

export async function waitResponse(
  input: Input<'wait'>,
  runtime: Runtime,
  request: Request,
) {
  const control = new AbortController();
  const wait = await prepare(
    runtime,
    input,
    AbortSignal.any([request.signal, control.signal]),
  );
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start: (controller) => void stream(wait, control.signal, controller),
    cancel: () => control.abort(),
  });
  return new Response(body, { headers: noStore(WAIT_CONTENT_TYPE) });
}
