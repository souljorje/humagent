/** A client of a running server, for the agent's commands. It holds the control token. */
import { hc } from 'hono/client';

import type { ControlApp } from '@/server/control/app';
import { SESSION_PARAM } from '@/shared/api';
import { readReply, rpcError } from '@/shared/rpc';

import { readRecord, type ServerRecord } from './record';

/** The longest time for a reply. */
const REPLY_LIMIT = 65000;
const timeout = (ms = REPLY_LIMIT) => ({
  init: { signal: AbortSignal.timeout(ms) },
});
const sessionParam = (id: string) => ({ id: encodeURIComponent(id) });

function createClient({ origin, token, version }: ServerRecord) {
  const { api } = hc<ControlApp>(origin, {
    headers: { authorization: `Bearer ${token}` },
  });
  const session = api.sessions[SESSION_PARAM];
  return {
    version,
    open: (source: string, network: boolean) =>
      readReply(api.open.$post({ json: { source, network } }, timeout())),
    sessions: () => readReply(api.sessions.$get({}, timeout())),
    session: (id: string) =>
      readReply(session.$get({ param: sessionParam(id) }, timeout())),
    complete: (id: string, receipt: string) =>
      readReply(
        session.complete.$post(
          { param: sessionParam(id), json: { receipt } },
          timeout(),
        ),
      ),
    /** Wait without a timeout. A late error arrives in the body after a 200 status. */
    wait: async (id: string) => {
      const result = await readReply(
        session.wait.$post({ param: sessionParam(id), json: {} }),
      );
      if ('error' in result) throw rpcError(result);
      return result;
    },
    end: (id: string) =>
      readReply(
        session.end.$post({ param: sessionParam(id), json: {} }, timeout()),
      ),
    stop: () => readReply(api.stop.$post({ json: {} }, timeout())),
  };
}
export type Client = ReturnType<typeof createClient>;

/** Return a client only when the recorded server of this directory answers its health check. */
export async function connect(directory: string): Promise<Client | null> {
  const record = readRecord(directory);
  if (!record) return null;
  try {
    const health = hc<ControlApp>(record.origin).health;
    const info = await readReply(health.$get({}, timeout(1000)));
    return info.app === 'humagent' && info.pid === record.pid
      ? createClient(record)
      : null;
  } catch {
    return null;
  }
}
