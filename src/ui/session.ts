/** Credentialed access to one session. */
import { hc } from 'hono/client';

import type { ControlApp } from '@/server/control/app';
import { SESSION_HEADER, SESSION_PARAM, type WriteReply } from '@/shared/api';
import type { WorkspaceView } from '@/shared/feedback';
import { readReply, type RpcReply } from '@/shared/rpc';

import type { prepareEdit, prepareSave } from './reviews';

interface Options {
  /** The newest session view. */
  view(view: WorkspaceView): void;
  /** A write failed, so the shown view can be old. */
  failed(): void;
}
interface Access {
  readonly credential: string;
  readonly options: Options;
  /** The number of the last sent request. */
  sent: number;
  /** The number of the request whose view is shown. */
  shown: number;
  /** Settles after the last write. */
  writes: Promise<unknown>;
}

async function request<T extends WriteReply | WorkspaceView>(
  access: Access,
  send: () => Promise<RpcReply<T>>,
) {
  if (!access.credential)
    throw new Error('Open this session through the Humagent CLI.');
  const ticket = ++access.sent;
  const body = await readReply(send());
  // A slow read never replaces the result of a newer write.
  if (ticket > access.shown) {
    access.shown = ticket;
    access.options.view('session' in body ? body.session : body);
  }
  return body;
}

/** Writes run one at a time, in order. Every write returns the fresh session view. */
async function write<T extends WriteReply>(
  access: Access,
  send: () => Promise<RpcReply<T>>,
) {
  const result = access.writes.then(() => request(access, send));
  access.writes = result.catch(() => {});
  try {
    return await result;
  } catch (error) {
    access.options.failed();
    throw error;
  }
}

export function createSession(id: string, options: Options) {
  const key = `humagent:key:${id}`;
  // The URL fragment carries the credential once. Session storage keeps it for this tab.
  if (location.hash) {
    sessionStorage.setItem(key, location.hash.slice(1));
    history.replaceState(null, '', location.pathname + location.search);
  }
  const access: Access = {
    credential: sessionStorage.getItem(key) ?? '',
    options,
    sent: 0,
    shown: 0,
    writes: Promise.resolve(),
  };
  const session = hc<ControlApp>('', {
    headers: { [SESSION_HEADER]: access.credential },
  }).api.sessions[SESSION_PARAM];
  const param = { id: encodeURIComponent(id) };
  const review = session.reviews[':review'];
  return {
    read: () => request(access, () => session.$get({ param })),
    attachPage: (documentId: string) =>
      write(access, () => session.page.$post({ param, json: { documentId } })),
    saveReview: (
      checked: ReturnType<typeof prepareSave> & { revision: string },
    ) => write(access, () => session.reviews.$post({ param, json: checked })),
    editReview: (
      reviewId: string,
      changes: ReturnType<typeof prepareEdit> & { revision: string },
    ) =>
      write(access, () =>
        review.$patch({
          param: { ...param, review: encodeURIComponent(reviewId) },
          json: changes,
        }),
      ),
    removeReview: (reviewId: string, revision: string) =>
      write(access, () =>
        review.$delete({
          param: { ...param, review: encodeURIComponent(reviewId) },
          query: { revision },
        }),
      ),
    setInstruction: (instruction: string) =>
      write(access, () =>
        session.instruction.$put({ param, json: { instruction } }),
      ),
    send: (revision: string | undefined) =>
      write(access, () => session.send.$post({ param, json: { revision } })),
    end: () => write(access, () => session.end.$post({ param, json: {} })),
  };
}
export type Session = ReturnType<typeof createSession>;
