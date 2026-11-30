/** Discover the control origin and bind its typed agent client. */
import { createClient } from '@/protocol';
import { object } from '@/shared/validate';
import { readRecord } from './record';

export async function connect(directory: string) {
  const record = readRecord(directory);
  if (
    !record?.origin ||
    !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(record.origin) ||
    !record.token ||
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0
  )
    return null;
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
      record,
      rpcStop: info.rpcStop === true,
      client: createClient({
        origin: record.origin,
        auth: { role: 'agent', token: record.token },
      }),
    };
  } catch {
    return null;
  }
}
