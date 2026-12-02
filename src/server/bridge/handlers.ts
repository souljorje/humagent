import { randomUUID } from 'node:crypto';

import type { Input, Name, Output } from '@/protocol';
import {
  agentStatus,
  change,
  closeRuntime,
  deliver,
  endSession,
  ownerSnapshot,
  type Runtime,
} from '@/server/runtime';
import { getSession } from '@/server/sessions/store';
import { canSend } from '@/session/views';
import { ensure } from '@/shared/validate';

import type { Access } from './access';

type UnaryName = Exclude<Name, 'wait'>;
type Handler<K extends UnaryName> = (
  input: Input<K>,
  runtime: Runtime,
  access: Access,
) => Output<K>;

function ownerSession(runtime: Runtime, access: Access) {
  ensure(access.role === 'owner', 'Owner access required', 'FORBIDDEN', 403);
  return getSession(runtime.store, access.session);
}

export const handlers: { [K in UnaryName]: Handler<K> } = {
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
  end: ({ session, discard }, runtime) => ({
    ...agentStatus(runtime, endSession(runtime, session, 'agent', discard)),
    ended: true,
  }),
  clean(_, runtime) {
    let removed = 0;
    for (const session of runtime.store.sessions.values())
      if (!change(runtime, session, { type: 'clean', role: 'agent' }).session)
        removed++;
    return { removed };
  },
  stop(_, runtime) {
    // Let the stop reply leave before closing the listener.
    setTimeout(() => closeRuntime(runtime), 25);
    return { stopped: true };
  },
  saveDraft(input, runtime, access) {
    const { snapshot, reviewId } = change(
      runtime,
      ownerSession(runtime, access),
      {
        ...input,
        type: 'saveDraft',
        role: 'owner',
        id: randomUUID(),
      },
    );
    ensure(reviewId, 'The saved draft has no ID', 'INTERNAL_ERROR', 500);
    return { ...ownerSnapshot(snapshot), reviewId };
  },
  editDraft(input, runtime, access) {
    const { snapshot } = change(runtime, ownerSession(runtime, access), {
      ...input,
      type: 'editDraft',
      role: 'owner',
    });
    return ownerSnapshot(snapshot);
  },
  removeDraft(input, runtime, access) {
    const { snapshot } = change(runtime, ownerSession(runtime, access), {
      ...input,
      type: 'removeDraft',
      role: 'owner',
    });
    return ownerSnapshot(snapshot);
  },
  setInstruction(input, runtime, access) {
    const { snapshot } = change(runtime, ownerSession(runtime, access), {
      ...input,
      type: 'setInstruction',
      role: 'owner',
    });
    return ownerSnapshot(snapshot);
  },
  send(input, runtime, access) {
    const session = ownerSession(runtime, access);
    ensure(!session.ended, 'Session has ended', 'ENDED', 410);
    ensure(
      canSend(session, runtime.waiting.has(session.id)),
      'Start an agent wait before sending feedback',
      'AGENT_UNAVAILABLE',
      409,
    );
    const { snapshot: sent } = change(runtime, session, {
      ...input,
      type: 'send',
      role: 'owner',
      id: randomUUID(),
    });
    const feedback = sent.feedback.at(-1)!;
    deliver(runtime, sent);
    return { ...ownerSnapshot(sent), feedback };
  },
  endSession({ discard }, runtime, access) {
    const { id } = ownerSession(runtime, access);
    return ownerSnapshot(endSession(runtime, id, 'owner', discard));
  },
  view: (_, runtime, access) => ownerSnapshot(ownerSession(runtime, access)),
};
