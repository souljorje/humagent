import type { RpcClient } from '@humagent/contracts/capabilities';

import { rpcClient } from './request';

export type AgentClient = RpcClient['agent'];

export function createAgentClient(origin: string, token: string): AgentClient {
  return rpcClient(origin, { authorization: `Bearer ${token}` }).agent;
}
