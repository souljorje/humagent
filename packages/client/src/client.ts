import type { RpcClient } from '@humagent/contracts/operations';
import type { AgentName } from '@humagent/contracts/roles';

import { rpcClient } from './request';

export type Client = Pick<RpcClient, AgentName>;

export function createAgentClient(origin: string, token: string): Client {
  return rpcClient(origin, { authorization: `Bearer ${token}` });
}
