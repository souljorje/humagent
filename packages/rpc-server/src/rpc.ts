import { contract } from '@humagent/contracts/capabilities';
import {
  type ErrorCode,
  rpcErrors,
  rpcErrorStatuses,
} from '@humagent/contracts/errors';
import {
  CONTENT_TYPE_HEADER,
  HEARTBEAT_INTERVAL_MS,
  JSON_MIME,
  PROTOCOL_CHANGED,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  RPC_PATH,
  rpcResponseHeaders,
} from '@humagent/contracts/wire';
import * as agent from '@humagent/core/agent';
import type { Actor, Owner } from '@humagent/core/authorization';
import { owner } from '@humagent/core/owner';
import type { ApplicationPorts } from '@humagent/core/ports';
import {
  cloneJson,
  errorMessage,
  LIMITS,
  OperationError,
} from '@humagent/shared';
import { implement, ORPCError } from '@orpc/server';
import { BodyLimitPlugin, RPCHandler } from '@orpc/server/fetch';
import type { Env, Hono } from 'hono';

import { rpcFailure } from './rpc-errors';
import { waitEvents } from './wait';

interface Context {
  readonly ports: ApplicationPorts;
  readonly request: Request;
  readonly actor?: Actor;
}

interface Call<I> {
  readonly context: Context;
  readonly input: I;
  readonly signal?: AbortSignal;
}

function bindOwner<I, O>(
  run: (ports: ApplicationPorts, actor: Owner, input: I) => O,
) {
  // The interceptor matches the actor to the namespace before decoding.
  return ({ context, input }: Call<I>) =>
    run(context.ports, context.actor as Owner, input);
}

function bindAgent<I, O>(
  run: (ports: ApplicationPorts, input: I, signal?: AbortSignal) => O,
) {
  return ({ context, input, signal }: Call<I>) =>
    run(context.ports, input, signal);
}

const rpc = implement(contract).$context<Context>();
const router = rpc.router({
  agent: {
    wait: rpc.agent.wait.handler(bindAgent(waitEvents)),
    status: rpc.agent.status.handler(bindAgent(agent.status)),
    clean: rpc.agent.clean.handler(bindAgent(agent.clean)),
    rebind: rpc.agent.rebind.handler(bindAgent(agent.rebind)),
    report: rpc.agent.report.handler(bindAgent(agent.report)),
    respond: rpc.agent.respond.handler(bindAgent(agent.respond)),
    transfer: rpc.agent.transfer.handler(bindAgent(agent.transfer)),
    release: rpc.agent.release.handler(bindAgent(agent.release)),
    query: rpc.agent.query.handler(bindAgent(agent.query)),
    stop: rpc.agent.stop.handler(bindAgent(agent.stop)),
  },
  owner: {
    saveDraft: rpc.owner.saveDraft.handler(bindOwner(owner.saveDraft)),
    confirm: rpc.owner.confirm.handler(bindOwner(owner.confirm)),
    lookupConfirmation: rpc.owner.lookupConfirmation.handler(
      bindOwner(owner.lookupConfirmation),
    ),
    removeDraft: rpc.owner.removeDraft.handler(bindOwner(owner.removeDraft)),
    setInstruction: rpc.owner.setInstruction.handler(
      bindOwner(owner.setInstruction),
    ),
    send: rpc.owner.send.handler(bindOwner(owner.send)),
    reply: rpc.owner.reply.handler(bindOwner(owner.reply)),
    withdraw: rpc.owner.withdraw.handler(bindOwner(owner.withdraw)),
    clearCompleted: rpc.owner.clearCompleted.handler(
      bindOwner(owner.clearCompleted),
    ),
    view: rpc.owner.view.handler(bindOwner(owner.view)),
  },
});

// RFC 9110 allows empty parameter slots.
const TOKEN = String.raw`[!#$%&'*+.^_\x60|~0-9a-z-]+`;
const QUOTED = String.raw`"(?:[\t\x20\x21\x23-\x5b\x5d-\x7e\x80-\xff]|\\[\t\x20-\x7e\x80-\xff])*"`;
const JSON_MEDIA_TYPE = new RegExp(
  String.raw`^[ \t]*${JSON_MIME}[ \t]*(?:;[ \t]*(?:${TOKEN}=(?:${TOKEN}|${QUOTED})[ \t]*)?)*$`,
  'i',
);

function checkHeaders({ headers }: Request) {
  if (headers.get(PROTOCOL_HEADER) !== PROTOCOL_VERSION)
    throw new ORPCError('PROTOCOL_MISMATCH', { message: PROTOCOL_CHANGED });
  const hint = headers.get('standard-server');
  if (
    !JSON_MEDIA_TYPE.test(headers.get(CONTENT_TYPE_HEADER) ?? '') ||
    (hint !== null && hint !== 'json')
  )
    throw new ORPCError('CONTENT_TYPE', rpcErrors.CONTENT_TYPE);
}

async function jsonInput(decode: () => Promise<unknown>) {
  let input: unknown;
  try {
    input = await decode();
  } catch (error) {
    if (error instanceof ORPCError) throw error;
    throw new ORPCError('INVALID_JSON', rpcErrors.INVALID_JSON);
  }
  try {
    return cloneJson(input);
  } catch (error) {
    throw new ORPCError('INVALID_INPUT', { message: errorMessage(error) });
  }
}

export function registerRpc<E extends Env>(
  app: Hono<E>,
  ports: ApplicationPorts,
  authenticate: (request: Request) => Actor,
) {
  const handler = new RPCHandler(router, {
    errorStatuses: rpcErrorStatuses,
    plugins: [
      new BodyLimitPlugin({
        maxBodySize: LIMITS.rpcBody,
        error: () => new ORPCError('TOO_LARGE', rpcErrors.TOO_LARGE),
      }),
    ],
    toFetchResponse: {
      eventStream: { keepAlive: { interval: HEARTBEAT_INTERVAL_MS } },
    },
    interceptors: [
      async ({ next, ...options }) => {
        try {
          const { context, path, decodeInput } = options;
          const actor = authenticate(context.request);
          if (path[0] !== actor.role)
            throw new ORPCError('FORBIDDEN', {
              message: 'Operation is forbidden on this origin',
            });
          checkHeaders(context.request);
          return await next({
            ...options,
            context: { ...context, actor },
            decodeInput: () => jsonInput(decodeInput),
          });
        } catch (error) {
          throw rpcFailure(error);
        }
      },
    ],
  });

  app.post(`${RPC_PATH}/:actor/:operation`, async ({ req }) => {
    const result = await handler.handle(req.raw, {
      prefix: RPC_PATH,
      context: { ports, request: req.raw },
    });
    if (!result.matched)
      throw new OperationError<ErrorCode>(
        'NOT_FOUND',
        rpcErrors.NOT_FOUND.message,
      );
    for (const [key, value] of Object.entries(rpcResponseHeaders))
      result.response.headers.set(key, value);
    return result.response;
  });
}
