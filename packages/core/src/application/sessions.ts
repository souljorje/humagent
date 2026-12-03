import type { LiveSnapshot, OwnerSnapshot } from '@humagent/contracts/values';

import {
  apply,
  isIdleExpired,
  ownerView,
  type Session,
  type Write,
} from '#session';
import { agentState, canSend } from '#session/views';

import { type Actor, authorize, type Owner } from './access';
import { ensure, OperationError } from './errors';
import type { ApplicationPorts, Waiter } from './ports';

export function getSession(ports: ApplicationPorts, id: string) {
  const failure = ports.readErrors.find((entry) => entry.id === id);
  if (failure) throw new OperationError('CORRUPT_SESSION', failure.message);
  const session = ports.sessions.get(id);
  ensure(session, 'NOT_FOUND', 'Session not found');
  return session;
}

export function ownerSession(ports: ApplicationPorts, actor: Owner) {
  return getSession(ports, actor.session);
}

export function ownerSnapshot(session: Session): OwnerSnapshot {
  return { version: session.version, session: ownerView(session) };
}

export function view(ports: ApplicationPorts, actor: Actor) {
  authorize('view', actor);
  return ownerSnapshot(ownerSession(ports, actor));
}

function liveSnapshot(ports: ApplicationPorts, session: Session): LiveSnapshot {
  const { waiting, working } = ports.presence(session.id);
  return {
    ...ownerSnapshot(session),
    agent: agentState(session, waiting, working),
    canSend: canSend(session, waiting),
  };
}

export function liveView(ports: ApplicationPorts, actor: Actor) {
  authorize('liveView', actor);
  const session = ports.sessions.get(actor.session);
  return session && liveSnapshot(ports, session);
}

export function publish(
  ports: ApplicationPorts,
  session: Session,
  removed = false,
) {
  ports.publish(session.id, () => liveSnapshot(ports, session), removed);
}

export function publishCurrent(ports: ApplicationPorts, id: string) {
  const session = ports.sessions.get(id);
  if (session) publish(ports, session);
}

export function interrupt(ports: ApplicationPorts, id: string, waiter: Waiter) {
  if (waiter.resolve({ status: 'interrupted', session: id }))
    publishCurrent(ports, id);
}

function settleEnded(ports: ApplicationPorts, id: string) {
  ports.waiter(id)?.resolve({ status: 'ended', session: id });
}

function remove(ports: ApplicationPorts, session: Session) {
  const { id } = session;
  ports.persist(id, null);
  ports.setWorking(id, false);
  const snapshot = {
    ...session,
    ended: true,
    version: session.version + 1,
    reviews: [],
    feedback: [],
    instruction: '',
  };
  settleEnded(ports, id);
  publish(ports, snapshot, true);
  return snapshot;
}

export function sweepIdle(ports: ApplicationPorts, startup = false) {
  const at = ports.now();
  for (const session of ports.sessions.values()) {
    if (!isIdleExpired(session, at)) continue;
    try {
      remove(ports, session);
    } catch (error) {
      if (startup) throw error;
      // Keep the session intact and retry at the next sweep.
    }
  }
}

export type WriteInput<T extends Write['type']> = Omit<
  Extract<Write, { type: T }>,
  'type' | 'at'
>;

type WithoutTime<T = Write> = T extends Write ? Omit<T, 'at'> : never;

export function write(
  ports: ApplicationPorts,
  session: Session,
  input: WithoutTime,
) {
  const result = apply(session, { ...input, at: ports.now() });
  if (!result.ok) throw new OperationError(result.code, result.message);
  if (result.session && result.session !== session)
    ports.persist(session.id, result.session);
  return result;
}

export function change(
  ports: ApplicationPorts,
  session: Session,
  input: WithoutTime,
) {
  const result = write(ports, session, input);
  const next = result.session;
  if (!next) return { ...result, snapshot: remove(ports, session) };
  if (!next.receipt) ports.setWorking(session.id, false);
  if (input.type === 'end') settleEnded(ports, session.id);
  if (next !== session) publish(ports, next);
  return { ...result, snapshot: next };
}
