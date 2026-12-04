import type { Input, Output } from '@humagent/contracts/operations';
import type { WaitEvent } from '@humagent/contracts/wire';
import type { Actor } from '@humagent/core/access';
import type { ApplicationPorts } from '@humagent/core/ports';
import { wait } from '@humagent/core/sources';
import { AsyncIteratorClass, ORPCError } from '@orpc/server';

import { rpcFailure } from './rpc-errors';

export async function waitEvents(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'wait'>,
  signal?: AbortSignal,
): Promise<Output<'wait'>> {
  const cancel = new AbortController();
  const prepared = await wait(
    ports,
    actor,
    input,
    signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal,
  );
  // Observe errors even if delivery fails before the consumer reads the first event.
  const result = prepared.result.catch(rpcFailure);
  let opened = prepared.opened;
  let sent = false;
  return new AsyncIteratorClass<WaitEvent, undefined>(
    async () => {
      if (opened) {
        const event = { event: 'opened' as const, ...opened };
        opened = undefined;
        return { done: false, value: event };
      }
      if (sent) return { done: true, value: undefined };
      sent = true;
      const value = await result;
      if (value instanceof ORPCError) throw value;
      return { done: false, value: { event: 'result', result: value } };
    },
    async () => cancel.abort(),
  );
}
