import path from 'node:path';

import {
  encodeWaitFrame,
  type Input,
  WAIT_CONTENT_TYPE,
  type WaitEvent,
  type WaitResult,
} from '@/protocol';
import { appTarget } from '@/server/app-url';
import { noStore } from '@/server/http-headers';
import { fileSourceOf, isUrl } from '@/server/pages/sources';
import {
  agentStatus,
  change,
  deliver,
  openedSession,
  pageServer,
  reserve,
  type Runtime,
} from '@/server/runtime';
import { openSession } from '@/server/sessions/store';
import { ensure, Failure } from '@/shared/validate';

import { failure } from './http';

interface Wait {
  readonly opened?: Extract<WaitEvent, { event: 'opened' }>;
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
  app: ReturnType<typeof appTarget> | undefined,
) {
  const { source, done, network } = input;
  const value = app?.source ?? path.resolve(source);
  // A receipt remains completable after its source is deleted.
  const recorded =
    done && !app ? receiptSession(runtime, value, done) : undefined;
  if (recorded?.ended) return recorded;
  const canonical = app
    ? { kind: 'url' as const, value, network: true }
    : await fileSourceOf(value, runtime.directory, network).catch((error) => {
        if (recorded && error instanceof Failure && error.code === 'NOT_FOUND')
          return recorded.source;
        throw error;
      });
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

function available(runtime: Runtime, id: string, signal: AbortSignal) {
  if (runtime.closing || signal.aborted) return false;
  ensure(
    !runtime.waiting.has(id),
    'Another agent is already waiting',
    'LISTENER_ACTIVE',
    409,
  );
  return true;
}

async function prepare(
  runtime: Runtime,
  input: Input<'wait'>,
  signal: AbortSignal,
): Promise<Wait> {
  const app = isUrl(input.source) ? appTarget(input.source) : undefined;
  const { id } = await resolveSession(runtime, input, signal, app);
  if (!available(runtime, id, signal))
    return resultOf({ status: 'interrupted', session: id });

  const session = runtime.store.sessions.get(id);
  const recoverEnded = session?.ended && !input.done;
  const page =
    session && (!session.ended || recoverEnded)
      ? await pageServer(runtime, session, app?.host)
      : undefined;
  if (page && !available(runtime, id, signal))
    return resultOf({ status: 'interrupted', session: id });

  const latest = runtime.store.sessions.get(id);
  const current =
    input.done && latest
      ? change(runtime, latest, {
          type: 'complete',
          role: 'agent',
          receipt: input.done,
        }).session
      : latest;
  if (!current || !page || (current.ended && !recoverEnded))
    return resultOf({ status: 'ended', session: id });

  const opened = openedSession(current, page, app?.entry);
  const early = {
    event: 'opened' as const,
    ...opened,
    ...(current.ended ? { ended: true as const } : {}),
  };
  if (input.openOnly)
    return {
      opened: early,
      result: Promise.resolve({
        ...(input.done ? agentStatus(runtime, current) : {}),
        ...opened,
      }),
    };

  const waiter = reserve(runtime, id, signal);
  if (current.feedback.length) deliver(runtime, current);
  return { opened: early, result: waiter.promise };
}

async function stream(
  wait: Wait,
  stopped: AbortSignal,
  controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>,
) {
  if (wait.opened) controller.enqueue(encodeWaitFrame(wait.opened));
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
    start: (controller) => {
      stream(wait, control.signal, controller);
    },
    cancel: () => control.abort(),
  });
  return new Response(body, { headers: noStore(WAIT_CONTENT_TYPE) });
}
