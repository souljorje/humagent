/** Discover the control origin and bind its typed agent client. */
import { createAgentClient } from '@humagent/client';
import { PROTOCOL_HEADER } from '@humagent/contracts/wire';
import { status } from '@humagent/core/lifecycle';

import { artifactReader } from './artifacts/store';
import { readRecord } from './record';
import { object } from './validation';

export async function connect(directory: string) {
  const record = readRecord(directory);
  if (record?.origin === undefined) return null;
  try {
    const response = await fetch(new URL('/health', record.origin), {
      redirect: 'error',
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const info = await response.json();
    object(info);
    if (
      info.app !== 'humagent' ||
      info.pid !== record.pid ||
      typeof info.version !== 'string' ||
      !info.version ||
      info.version !== record.version
    )
      return null;
    return {
      version: info.version,
      protocol: response.headers.get(PROTOCOL_HEADER),
      record,
      client: createAgentClient(record.origin, record.token),
    };
  } catch {
    return null;
  }
}

export function offlineStatus(
  directory: string,
  input: { readonly artifact?: string },
) {
  return status(
    {
      storage: artifactReader(directory),
      waiters: { current: () => undefined },
    },
    { role: 'agent' },
    input,
  );
}
