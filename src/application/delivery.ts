import type { Session } from '@/session';
import { canSend } from '@/session/views';

import { type Actor, authorize } from './access';
import { ensure } from './errors';
import type { ApplicationPorts } from './ports';
import {
  change,
  ownerSession,
  ownerSnapshot,
  publish,
  publishCurrent,
  write,
  type WriteInput,
} from './sessions';

export function deliver(ports: ApplicationPorts, session: Session) {
  const { id } = session;
  const waiter = ports.waiter(id);
  if (!waiter) return;
  try {
    const { delivery, session: taken } = write(ports, session, {
      type: 'take',
      receipt: ports.newId(),
    });
    if (delivery && taken) {
      ports.setWorking(id, true);
      waiter.resolve({ ...delivery, session: id });
      publish(ports, taken);
    }
  } catch (error) {
    if (waiter.reject(error)) publishCurrent(ports, id);
  }
}

export function complete(
  ports: ApplicationPorts,
  actor: Actor,
  id: string,
  receipt: string,
) {
  authorize('complete', actor);
  const session = ports.sessions.get(id);
  return (
    session && change(ports, session, { type: 'complete', receipt }).session
  );
}

export function send(
  ports: ApplicationPorts,
  actor: Actor,
  input: Omit<WriteInput<'send'>, 'id'>,
) {
  authorize('send', actor);
  const session = ownerSession(ports, actor);
  ensure(!session.ended, 'ENDED', 'Session has ended');
  ensure(
    canSend(session, ports.presence(session.id).waiting),
    'AGENT_UNAVAILABLE',
    'Start an agent wait before sending feedback',
  );
  const { snapshot: sent } = change(ports, session, {
    ...input,
    type: 'send',
    id: ports.newId(),
  });
  const feedback = sent.feedback.at(-1)!;
  deliver(ports, sent);
  return { ...ownerSnapshot(sent), feedback };
}
