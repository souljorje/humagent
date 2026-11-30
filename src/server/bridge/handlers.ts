import { randomUUID } from 'node:crypto';
import type { Input, Name, Output, Streamed } from '@/protocol';
import { ensure } from '@/shared/validate';
import {
  agentStatus,
  change,
  closeRuntime,
  deliver,
  ownerSnapshot,
  settle,
  type Runtime,
} from '@/server/runtime';
import { getSession } from '@/server/sessions/store';
import type { Access } from './access';
import { waitResponse } from './wait';

type Handler<K extends Name> = (
  input: Input<K>,
  runtime: Runtime,
  access: Access,
  request: Request,
) => Streamed<K> extends true ? Promise<Response> : Output<K>;

function ownerSession(runtime: Runtime, access: Access) {
  ensure(access.role === 'owner', 'Owner access required', 'FORBIDDEN', 403);
  return getSession(runtime.store, access.session);
}

export const handlers: { [K in Name]: Handler<K> } = {
  wait: (input, runtime, _, request) => waitResponse(input, runtime, request),
  status({ session }, runtime) {
    const { store } = runtime;
    return session
      ? agentStatus(runtime, getSession(store, session))
      : {
          sessions: Array.from(store.sessions.values(), (saved) =>
            agentStatus(runtime, saved),
          ),
          errors: store.errors,
        };
  },
  end({ session: id, discard }, runtime) {
    const session = getSession(runtime.store, id);
    const { session: ended } = change(runtime, session, {
      type: 'end',
      role: 'agent',
      discard,
    });
    const waiter = runtime.waiting.get(id);
    if (waiter) settle(runtime, id, waiter, { status: 'ended', session: id });
    return {
      ...agentStatus(
        runtime,
        ended ?? { ...session, reviews: [], instruction: '' },
      ),
      ended: true,
    };
  },
  clean(_, runtime) {
    let removed = 0;
    for (const session of runtime.store.sessions.values())
      if (!change(runtime, session, { type: 'clean', role: 'agent' }).session)
        removed++;
    return { removed };
  },
  stop(_, runtime) {
    // Let the stop reply leave before closing the listener.
    setTimeout(() => void closeRuntime(runtime), 25);
    return { stopped: true };
  },
  saveDraft(input, runtime, access) {
    const { session, reviewId } = change(
      runtime,
      ownerSession(runtime, access),
      {
        ...input,
        type: 'saveDraft',
        role: 'owner',
        id: randomUUID(),
      },
    );
    return { ...ownerSnapshot(session!), reviewId: reviewId! };
  },
  editDraft(input, runtime, access) {
    const { session } = change(runtime, ownerSession(runtime, access), {
      ...input,
      type: 'editDraft',
      role: 'owner',
    });
    return ownerSnapshot(session!);
  },
  removeDraft(input, runtime, access) {
    const { session } = change(runtime, ownerSession(runtime, access), {
      ...input,
      type: 'removeDraft',
      role: 'owner',
    });
    return ownerSnapshot(session!);
  },
  setInstruction(input, runtime, access) {
    const { session } = change(runtime, ownerSession(runtime, access), {
      ...input,
      type: 'setInstruction',
      role: 'owner',
    });
    return ownerSnapshot(session!);
  },
  send(input, runtime, access) {
    const session = ownerSession(runtime, access);
    ensure(!session.ended, 'Session has ended', 'ENDED', 410);
    ensure(
      runtime.waiting.has(session.id) || session.feedback.length,
      'Start an agent wait before sending feedback',
      'AGENT_UNAVAILABLE',
      409,
    );
    const { session: sent } = change(runtime, session, {
      ...input,
      type: 'send',
      role: 'owner',
      id: randomUUID(),
    });
    const feedback = sent!.feedback.at(-1)!;
    deliver(runtime, sent!);
    return { ...ownerSnapshot(sent!), feedback };
  },
  view: (_, runtime, access) => ownerSnapshot(ownerSession(runtime, access)),
};
