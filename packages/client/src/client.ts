import type { RpcClient } from '@humagent/contracts/capabilities';

import { rpcClient } from './request';

export type Client = RpcClient['agent'];

export function createAgentClient(origin: string, token: string): Client {
  return rpcClient(origin, { authorization: `Bearer ${token}` }).agent;
}
