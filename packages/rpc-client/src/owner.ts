import type { RpcClient } from '@humagent/contracts/capabilities';
import { OWNER_KEY_HEADER } from '@humagent/contracts/wire';

import { rpcClient } from './request';

export { createORPCErrorFromJson } from '@orpc/client';

export {
  type InferClientError,
  ORPCError,
  rpcStatus,
  safe,
  type SafeResult,
} from './result';

export type OwnerClient = RpcClient['owner'];

export function createOwnerClient(origin: string, key: string): OwnerClient {
  return rpcClient(origin, { [OWNER_KEY_HEADER]: key }).owner;
}
