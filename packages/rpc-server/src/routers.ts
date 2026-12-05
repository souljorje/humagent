import {
  type AgentInput,
  type AgentName,
  type AgentResult,
  contract,
  type OwnerInput,
  type OwnerName,
  type OwnerOutput,
} from '@humagent/contracts/capabilities';
import { agent } from '@humagent/core/agent';
import type { Actor, Agent, Owner } from '@humagent/core/authorization';
import { owner } from '@humagent/core/owner';
import type { ApplicationPorts } from '@humagent/core/ports';
import { mapRecord } from '@humagent/shared';
import { implement } from '@orpc/server';

import { waitEvents } from './wait';

export interface RpcContext<A extends Actor> {
  readonly ports: ApplicationPorts;
  readonly request: Request;
  readonly authorize: () => A;
}

type OwnerContext = RpcContext<Owner>;
type AgentContext = RpcContext<Agent>;

type OwnerHandlers = {
  [K in OwnerName]: (
    ports: ApplicationPorts,
    actor: Owner,
    input: OwnerInput<K>,
  ) => OwnerOutput<K> | Promise<OwnerOutput<K>>;
};

type AgentHandlers = {
  [K in AgentName]: (
    ports: ApplicationPorts,
    input: AgentInput<K>,
    signal?: AbortSignal,
  ) => AgentResult<K> | Promise<AgentResult<K>>;
};

type ExtraKeys<T, Name> = Record<Exclude<keyof T, Name>, never>;

const ownerHandlers = owner satisfies OwnerHandlers &
  ExtraKeys<typeof owner, OwnerName>;
const agentHandlers = { ...agent, wait: waitEvents } satisfies AgentHandlers &
  ExtraKeys<typeof agent, AgentName>;

type HandlerOutputs<H> = {
  [K in keyof H]: H[K] extends (...args: never[]) => infer O ? O : never;
};

type Call<C, I> = {
  readonly context: C;
  readonly input: I;
  readonly signal?: AbortSignal;
};
type Inputs<H> = { [K in keyof H]: unknown };

function bindNamespace<
  H extends Record<string, unknown>,
  C,
  I extends Inputs<H>,
  O extends Inputs<H>,
  P extends Inputs<H>,
>(
  rpc: {
    [K in keyof H]: { handler(run: (call: Call<C, I[K]>) => O[K]): P[K] };
  },
  handlers: H,
  call: <K extends Extract<keyof H, string>>(
    run: H[K],
    call: Call<C, I[K]>,
  ) => O[K],
) {
  return mapRecord<H, P>(handlers, (key, run) =>
    rpc[key].handler((input) => call(run, input)),
  );
}

const ownerRpc = implement(contract.owner, {
  disableOutputValidation: true,
}).$context<OwnerContext>();
type OwnerProcedures = {
  [K in OwnerName]: ReturnType<(typeof ownerRpc)[K]['handler']>;
};
type OwnerInputs = { [K in OwnerName]: OwnerInput<K> };

export const ownerRouter = ownerRpc.router(
  bindNamespace<
    OwnerHandlers,
    OwnerContext,
    OwnerInputs,
    HandlerOutputs<OwnerHandlers>,
    OwnerProcedures
  >(ownerRpc, ownerHandlers, (run, { context, input }) =>
    run(context.ports, context.authorize(), input),
  ),
);

const agentRpc = implement(contract.agent, {
  disableOutputValidation: true,
}).$context<AgentContext>();
type AgentProcedures = {
  [K in AgentName]: ReturnType<(typeof agentRpc)[K]['handler']>;
};
type AgentInputs = { [K in AgentName]: AgentInput<K> };

export const agentRouter = agentRpc.router(
  bindNamespace<
    AgentHandlers,
    AgentContext,
    AgentInputs,
    HandlerOutputs<AgentHandlers>,
    AgentProcedures
  >(agentRpc, agentHandlers, (run, { context, input, signal }) =>
    run(context.ports, input, signal),
  ),
);
