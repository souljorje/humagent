import type { WaitEvent } from '@humagent/contracts/agent';
import {
  type AgentInput,
  type AgentResult,
  capabilities,
} from '@humagent/contracts/capabilities';
import { agent } from '@humagent/core/agent';
import type { ApplicationPorts } from '@humagent/core/ports';
import { AsyncIteratorClass, ORPCError } from '@orpc/server';

import { rpcFailure } from './rpc-errors';

export async function waitEvents(
  ports: ApplicationPorts,
  input: AgentInput<'wait'>,
  signal?: AbortSignal,
): Promise<AgentResult<'wait'>> {
  const cancel = new AbortController();
  const prepared = await agent.wait(
    ports,
    input,
    signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal,
  );
  // Observe errors even if delivery fails before the consumer reads the first event.
  const result = prepared.result.catch((error: unknown) =>
    rpcFailure(error, capabilities.agent.wait.errors),
  );
  let opened = prepared.opened;
  let sent = false;
  return new AsyncIteratorClass<WaitEvent, undefined>(
    async () => {
      if (opened) {
        const event: WaitEvent = { event: 'opened', ...opened };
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
