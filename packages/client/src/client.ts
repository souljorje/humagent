import { rpcClient } from './request';

export function createAgentClient(origin: string, token: string) {
  return rpcClient(origin, { authorization: `Bearer ${token}` });
}

export type Client = ReturnType<typeof createAgentClient>;
