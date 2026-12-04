import type { RpcClient } from '@humagent/contracts/operations';
import type { OwnerName } from '@humagent/contracts/roles';
import { OWNER_KEY_HEADER } from '@humagent/contracts/wire';

import { rpcClient } from './request';

export type OwnerClient = Pick<RpcClient, OwnerName>;

export function createOwnerClient(origin: string, key: string): OwnerClient {
  return rpcClient(origin, { [OWNER_KEY_HEADER]: key });
}
