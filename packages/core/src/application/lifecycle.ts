import type { QueryFilter } from '@humagent/contracts/values';

import { queryView } from '#session';

import { type Actor, authorize } from './access';
import { agentStatus } from './delivery';
import type { ApplicationPorts } from './ports';
import { change, getArtifact, ownerArtifact, ownerSnapshot } from './sessions';

type LifecyclePorts = Pick<
  ApplicationPorts,
  'storage' | 'notifications' | 'waiters' | 'now'
>;

type ArtifactSelection = { readonly session: string };
type AttemptSelection = ArtifactSelection & { readonly attempt: string };

export function status(
  ports: Pick<ApplicationPorts, 'storage' | 'waiters'>,
  actor: Actor,
  { session }: Partial<ArtifactSelection>,
) {
  authorize('status', actor);
  if (session) return agentStatus(ports, getArtifact(ports, session));
  const { artifacts, errors } = ports.storage.scan();
  return {
    sessions: artifacts.map((artifact) => agentStatus(ports, artifact)),
    errors,
  };
}

export function end(
  ports: LifecyclePorts,
  actor: Actor,
  { session, discard }: ArtifactSelection & { readonly discard?: boolean },
) {
  authorize('end', actor);
  const { artifact } = change(ports, getArtifact(ports, session), {
    type: 'end',
    discard,
  });
  return { ...agentStatus(ports, artifact!), ended: true as const };
}

export function clean(
  ports: LifecyclePorts,
  actor: Actor,
  { session }: Partial<ArtifactSelection>,
) {
  authorize('clean', actor);
  const artifacts = session
    ? [getArtifact(ports, session)]
    : ports.storage.scan().artifacts;
  let removed = 0;
  for (const artifact of artifacts) {
    const result = change(ports, artifact, {
      type: 'clean',
      waiting: !!ports.waiters.current(artifact.id),
    });
    if (!result.artifact) removed++;
  }
  return { removed };
}

export function clearCompleted(ports: LifecyclePorts, actor: Actor) {
  authorize('clearCompleted', actor);
  const result = change(ports, ownerArtifact(ports, actor), {
    type: 'clean',
    completedOnly: true,
  });
  return ownerSnapshot(result.artifact!);
}

export function release(
  ports: LifecyclePorts,
  actor: Actor,
  { session, attempt }: AttemptSelection,
) {
  authorize('release', actor);
  const result = change(ports, getArtifact(ports, session), {
    type: 'release',
    attempt,
  });
  return agentStatus(ports, result.artifact!);
}

export function transfer(
  ports: LifecyclePorts,
  actor: Actor,
  { session, attempt, to }: AttemptSelection & { readonly to: string },
) {
  authorize('transfer', actor);
  const result = change(ports, getArtifact(ports, session), {
    type: 'release',
    attempt,
    to,
  });
  return agentStatus(ports, result.artifact!);
}

export function query(
  ports: Pick<ApplicationPorts, 'storage'>,
  actor: Actor,
  { session, ...filter }: ArtifactSelection & QueryFilter,
) {
  authorize('query', actor);
  return queryView(getArtifact(ports, session), filter);
}

export function stop(
  { runtime }: Pick<ApplicationPorts, 'runtime'>,
  actor: Actor,
) {
  authorize('stop', actor);
  runtime.stop();
  return { stopped: true as const };
}
