import type { RpcClient } from '@humagent/contracts/capabilities';
import {
  PROTOCOL_CHANGED,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  protocolHeaders,
  RPC_PATH,
} from '@humagent/contracts/wire';
import { createORPCClient, createORPCErrorFromJson } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';

import { normalizeResultError } from './result';

export function rpcClient(
  origin: string,
  authorization: Record<string, string>,
): RpcClient {
  return createORPCClient<RpcClient>(
    new RPCLink({
      origin,
      url: RPC_PATH,
      headers: { ...protocolHeaders, ...authorization },
      async fetch(url, init) {
        const response = await globalThis.fetch(url, {
          ...init,
          credentials: 'omit',
          redirect: 'error',
        });
        if (response.headers.get(PROTOCOL_HEADER) !== PROTOCOL_VERSION) {
          response.body?.cancel().catch(() => {});
          throw createORPCErrorFromJson({
            defined: true,
            code: 'PROTOCOL_MISMATCH',
            message: PROTOCOL_CHANGED,
            data: undefined,
          });
        }
        return response;
      },
      interceptors: [
        async ({ next }) => {
          try {
            return await next();
          } catch (error) {
            throw normalizeResultError(error);
          }
        },
      ],
    }),
  );
}
