import type { AgentInput } from '@humagent/contracts/capabilities';
/** Discover the control origin and bind its typed agent client. */
import { health, HEALTH_PATH } from '@humagent/contracts/runtime-discovery';
import { PROTOCOL_HEADER } from '@humagent/contracts/wire';
import { agent } from '@humagent/core/agent';
import { createAgentClient } from '@humagent/rpc-client/agent';

import { artifactReader } from './artifacts/store';
import { readRecord } from './runtime-discovery';

export async function connect(directory: string) {
  const record = readRecord(directory);
  if (record?.origin === undefined) return null;
  try {
    const response = await fetch(new URL(HEALTH_PATH, record.origin), {
      redirect: 'error',
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const info = health.safeParse(await response.json());
    if (
      !info.success ||
      info.data.pid !== record.pid ||
      info.data.version !== record.version
    )
      return null;
    return {
      version: info.data.version,
      protocol: response.headers.get(PROTOCOL_HEADER),
      record,
      client: createAgentClient(record.origin, record.token),
    };
  } catch {
    return null;
  }
}

export function offlineStatus(directory: string, input: AgentInput<'status'>) {
  return agent.status(
    {
      now: Date.now,
      storage: artifactReader(directory),
      listeners: { current: () => undefined },
    },
    input,
  );
}
