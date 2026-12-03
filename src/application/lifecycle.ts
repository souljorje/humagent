import { agentView, type Session } from '@/session';

import { type Actor, authorize } from './access';
import type { ApplicationPorts } from './ports';
import { change, getSession, ownerSession, ownerSnapshot } from './sessions';

export function agentStatus(ports: ApplicationPorts, session: Session) {
  const { waiting, working } = ports.presence(session.id);
  return agentView(session, waiting, working);
}

export function status(
  ports: ApplicationPorts,
  actor: Actor,
  { session }: { readonly session?: string },
) {
  authorize('status', actor);
  return session
    ? agentStatus(ports, getSession(ports, session))
    : {
        sessions: Array.from(ports.sessions.values(), (saved) =>
          agentStatus(ports, saved),
        ),
        errors: ports.readErrors,
      };
}

export function end(
  ports: ApplicationPorts,
  actor: Actor,
  {
    session,
    discard,
  }: { readonly session: string; readonly discard?: boolean },
) {
  authorize('end', actor);
  const { snapshot } = change(ports, getSession(ports, session), {
    type: 'end',
    discard,
  });
  return { ...agentStatus(ports, snapshot), ended: true as const };
}

export function endSession(
  ports: ApplicationPorts,
  actor: Actor,
  { discard }: { readonly discard?: boolean },
) {
  authorize('endSession', actor);
  const { snapshot } = change(ports, ownerSession(ports, actor), {
    type: 'end',
    discard,
  });
  return ownerSnapshot(snapshot);
}

export function clean(ports: ApplicationPorts, actor: Actor) {
  authorize('clean', actor);
  let removed = 0;
  for (const session of ports.sessions.values())
    if (!change(ports, session, { type: 'clean' }).session) removed++;
  return { removed };
}

export function stop(ports: ApplicationPorts, actor: Actor) {
  authorize('stop', actor);
  ports.stop();
  return { stopped: true as const };
}
