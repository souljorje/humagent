import { capabilities } from '@humagent/contracts/capabilities';
import {
  type ErrorCode,
  requestErrors,
  rpcErrors,
  rpcErrorStatuses,
} from '@humagent/contracts/errors';
import {
  CONTENT_TYPE_HEADER,
  HEARTBEAT_INTERVAL_MS,
  JSON_MIME,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  RPC_PATH,
  rpcResponseHeaders,
} from '@humagent/contracts/wire';
import type { Actor, Agent, Owner } from '@humagent/core/authorization';
import type { ApplicationPorts } from '@humagent/core/ports';
import {
  cloneJson,
  errorMessage,
  LIMITS,
  OperationError,
} from '@humagent/shared';
import { ORPCError, type Router, RPCSerializer } from '@orpc/server';
import { BodyLimitPlugin, RPCHandler } from '@orpc/server/fetch';
import type { Env, Hono } from 'hono';

import { agentRouter, ownerRouter, type RpcContext } from './routers';
import { rpcFailure } from './rpc-errors';

// RFC 9110 allows empty parameter slots.
const TOKEN = String.raw`[!#$%&'*+.^_\x60|~0-9a-z-]+`;
const QUOTED = String.raw`"(?:[\t\x20\x21\x23-\x5b\x5d-\x7e\x80-\xff]|\\[\t\x20-\x7e\x80-\xff])*"`;
const JSON_MEDIA_TYPE = new RegExp(
  String.raw`^[ \t]*${JSON_MIME}[ \t]*(?:;[ \t]*(?:${TOKEN}=(?:${TOKEN}|${QUOTED})[ \t]*)?)*$`,
  'i',
);

function ensureRpcHeaders({ headers }: Request) {
  if (headers.get(PROTOCOL_HEADER) !== PROTOCOL_VERSION)
    throw new ORPCError('PROTOCOL_MISMATCH', rpcErrors.PROTOCOL_MISMATCH);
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

const serializer = new RPCSerializer();

function deny(authorize: () => Actor) {
  try {
    authorize();
    throw new ORPCError('FORBIDDEN', {
      message: 'Operation is forbidden on this origin',
    });
  } catch (error) {
    const failure = rpcFailure(error, requestErrors);
    return Response.json(
      serializer.serialize({ ...failure.toJSON(), defined: true }),
      {
        status: rpcErrorStatuses[failure.code] ?? 400,
        headers: rpcResponseHeaders,
      },
    );
  }
}

function registerRpc<E extends Env, A extends Actor>(
  app: Hono<E>,
  ports: ApplicationPorts,
  namespace: keyof typeof capabilities,
  router: Router<RpcContext<A>>,
  authenticate: (request: Request) => A,
) {
  const entries: Partial<
    Record<string, { readonly errors: typeof requestErrors }>
  > = capabilities[namespace];
  const handler = new RPCHandler<RpcContext<A>>(
    { [namespace]: router },
    {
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
            const { context, decodeInput } = options;
            const actor = context.authorize();
            ensureRpcHeaders(context.request);
            return await next({
              ...options,
              context: { ...context, authorize: () => actor },
              decodeInput: () => jsonInput(decodeInput),
            });
          } catch (error) {
            throw rpcFailure(
              error,
              entries[options.path[1] ?? '']?.errors ?? requestErrors,
            );
          }
        },
      ],
    },
  );

  app.post(`${RPC_PATH}/:namespace/:operation`, async ({ req }) => {
    const authorize = () => authenticate(req.raw);
    const requestedNamespace = req.param('namespace');
    if (requestedNamespace !== namespace) {
      const opposite = Object.entries(capabilities).find(
        ([name]) => name === requestedNamespace,
      )?.[1];
      if (opposite && Object.hasOwn(opposite, req.param('operation')))
        return deny(authorize);
    }
    const result = await handler.handle(req.raw, {
      prefix: RPC_PATH,
      context: { ports, request: req.raw, authorize },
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

export function registerOwnerRpc<E extends Env>(
  app: Hono<E>,
  ports: ApplicationPorts,
  authenticate: (request: Request) => Owner,
) {
  registerRpc(app, ports, 'owner', ownerRouter, authenticate);
}

export function registerAgentRpc<E extends Env>(
  app: Hono<E>,
  ports: ApplicationPorts,
  authenticate: (request: Request) => Agent,
) {
  registerRpc(app, ports, 'agent', agentRouter, authenticate);
}
