import type { Input } from '@humagent/contracts/operations';
import { WAIT_CONTENT_TYPE, type WaitFrame } from '@humagent/contracts/wire';
import type { Actor } from '@humagent/core/access';
import type { ApplicationPorts } from '@humagent/core/ports';
import { type Wait, wait } from '@humagent/core/sources';

import { failure, noStore, protocolHeaders } from './http';

const encoder = new TextEncoder();
const BEAT = new Uint8Array([10]);
const HEARTBEAT_MS = 5000;

function encodeWaitFrame(frame: WaitFrame) {
  return encoder.encode(JSON.stringify(frame) + '\n');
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
  ports: ApplicationPorts,
  actor: Actor,
  request: Request,
) {
  const control = new AbortController();
  const prepared = await wait(
    ports,
    actor,
    input,
    AbortSignal.any([request.signal, control.signal]),
  );
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start: (controller) => {
      stream(prepared, control.signal, controller);
    },
    cancel: () => control.abort(),
  });
  return new Response(body, {
    headers: noStore(WAIT_CONTENT_TYPE, protocolHeaders),
  });
}
