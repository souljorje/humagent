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

export type OwnerHandlers = {
  [K in OwnerName]: (
    ports: ApplicationPorts,
    actor: Owner,
    input: OwnerInput<K>,
  ) => OwnerOutput<K> | Promise<OwnerOutput<K>>;
};

export type AgentHandlers = {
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

const ownerRpc = implement(contract.owner, {
  disableOutputValidation: true,
}).$context<OwnerContext>();
type OwnerProcedures = {
  [K in OwnerName]: ReturnType<(typeof ownerRpc)[K]['handler']>;
};
const ownerBinders: {
  [K in OwnerName]: {
    handler(
      run: (call: {
        context: OwnerContext;
        input: OwnerInput<K>;
      }) => OwnerOutput<K> | Promise<OwnerOutput<K>>,
    ): OwnerProcedures[K];
  };
} = ownerRpc;

export const ownerRouter = ownerRpc.router(
  mapRecord<OwnerHandlers, OwnerProcedures>(ownerHandlers, (key, run) =>
    ownerBinders[key].handler(({ context, input }) =>
      run(context.ports, context.authorize(), input),
    ),
  ),
);

const agentRpc = implement(contract.agent, {
  disableOutputValidation: true,
}).$context<AgentContext>();
type AgentProcedures = {
  [K in AgentName]: ReturnType<(typeof agentRpc)[K]['handler']>;
};
const agentBinders: {
  [K in AgentName]: {
    handler(
      run: (call: {
        context: AgentContext;
        input: AgentInput<K>;
        signal?: AbortSignal;
      }) => AgentResult<K> | Promise<AgentResult<K>>,
    ): AgentProcedures[K];
  };
} = agentRpc;

export const agentRouter = agentRpc.router(
  mapRecord<AgentHandlers, AgentProcedures>(agentHandlers, (key, run) =>
    agentBinders[key].handler(({ context, input, signal }) =>
      run(context.ports, input, signal),
    ),
  ),
);
