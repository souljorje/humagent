import { createAgentClient } from '@humagent/client';
/** Discover the control origin and bind its typed agent client. */
import { health, HEALTH_PATH } from '@humagent/contracts/local';
import type { Input } from '@humagent/contracts/operations';
import { roles } from '@humagent/contracts/roles';
import { PROTOCOL_HEADER } from '@humagent/contracts/wire';
import { status } from '@humagent/core/lifecycle';

import { artifactReader } from './artifacts/store';
import { readRecord } from './record';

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

export function offlineStatus(directory: string, input: Input<'status'>) {
  return status(
    {
      roles,
      now: Date.now,
      storage: artifactReader(directory),
      waiters: { current: () => undefined },
    },
    { role: 'agent' },
    input,
  );
}
