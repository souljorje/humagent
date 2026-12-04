import type { RpcClient } from '@humagent/contracts/capabilities';
import {
  PROTOCOL_CHANGED,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  protocolHeaders,
  RPC_PATH,
} from '@humagent/contracts/wire';
import { OperationError } from '@humagent/shared';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';

import { rpcError } from './reply';

export function rpcClient(
  origin: string,
  authorization: Record<string, string>,
) {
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
          throw new OperationError('PROTOCOL_MISMATCH', PROTOCOL_CHANGED);
        }
        return response;
      },
      interceptors: [
        async ({ next }) => {
          try {
            return await next();
          } catch (error) {
            throw rpcError(error);
          }
        },
      ],
    }),
  );
}
