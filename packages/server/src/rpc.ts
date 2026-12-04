import {
  type ErrorCode,
  rpcErrors,
  rpcErrorStatuses,
} from '@humagent/contracts/errors';
import { contract, type Name } from '@humagent/contracts/operations';
import {
  CONTENT_TYPE_HEADER,
  JSON_MIME,
  LIVE_HEARTBEAT_MS,
  PROTOCOL_CHANGED,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  RPC_PATH,
  rpcResponseHeaders,
} from '@humagent/contracts/wire';
import { type Actor, authorize } from '@humagent/core/access';
import { view } from '@humagent/core/artifacts';
import { confirm, report, respond, send } from '@humagent/core/delivery';
import {
  clearCompleted,
  removeDraft,
  reply,
  saveDraft,
  setInstruction,
  setMode,
  withdraw,
} from '@humagent/core/drafts';
import {
  clean,
  end,
  query,
  release,
  status,
  stop,
  transfer,
} from '@humagent/core/lifecycle';
import type { ApplicationPorts } from '@humagent/core/ports';
import { rebind } from '@humagent/core/sources';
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

function bind<I, O>(
  run: (
    ports: ApplicationPorts,
    actor: Actor,
    input: I,
    signal?: AbortSignal,
  ) => O,
) {
  // The request interceptor establishes the actor before decoding the input.
  return ({ context, input, signal }: Call<I>) =>
    run(context.ports, context.actor!, input, signal);
}

const rpc = implement(contract).$context<Context>();
const router = rpc.router({
  wait: rpc.wait.handler(bind(waitEvents)),
  status: rpc.status.handler(bind(status)),
  end: rpc.end.handler(bind(end)),
  clean: rpc.clean.handler(bind(clean)),
  rebind: rpc.rebind.handler(bind(rebind)),
  report: rpc.report.handler(bind(report)),
  respond: rpc.respond.handler(bind(respond)),
  transfer: rpc.transfer.handler(bind(transfer)),
  release: rpc.release.handler(bind(release)),
  query: rpc.query.handler(bind(query)),
  stop: rpc.stop.handler(bind(stop)),
  saveDraft: rpc.saveDraft.handler(bind(saveDraft)),
  confirm: rpc.confirm.handler(bind(confirm)),
  setMode: rpc.setMode.handler(bind(setMode)),
  removeDraft: rpc.removeDraft.handler(bind(removeDraft)),
  setInstruction: rpc.setInstruction.handler(bind(setInstruction)),
  send: rpc.send.handler(bind(send)),
  reply: rpc.reply.handler(bind(reply)),
  withdraw: rpc.withdraw.handler(bind(withdraw)),
  clearCompleted: rpc.clearCompleted.handler(bind(clearCompleted)),
  view: rpc.view.handler(bind(view)),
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
      eventStream: { keepAlive: { interval: LIVE_HEARTBEAT_MS } },
    },
    interceptors: [
      async ({ next, ...options }) => {
        try {
          const { context, path, decodeInput } = options;
          const actor = authenticate(context.request);
          // oRPC has matched one procedure in the flat contract.
          authorize(context.ports, path[0] as Name, actor);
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

  app.post(`${RPC_PATH}/:operation`, async ({ req }) => {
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
