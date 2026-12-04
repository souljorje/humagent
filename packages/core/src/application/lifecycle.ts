import type { QueryFilter } from '@humagent/contracts/values';

import { queryView } from '#session';

import { type Actor, authorize } from './access';
import { agentStatus } from './delivery';
import type { ApplicationPorts, ArtifactStorage, Waiters } from './ports';
import { change, getArtifact, ownerArtifact, ownerSnapshot } from './sessions';

type LifecyclePorts = Pick<
  ApplicationPorts,
  'storage' | 'notifications' | 'waiters' | 'now'
>;

type ArtifactSelection = { readonly artifact: string };
type AttemptSelection = ArtifactSelection & { readonly attempt: string };

export function status(
  ports: {
    readonly storage: Pick<ArtifactStorage, 'load' | 'scan'>;
    readonly waiters: Pick<Waiters, 'current'>;
  },
  actor: Actor,
  { artifact }: Partial<ArtifactSelection>,
) {
  authorize('status', actor);
  if (artifact) return agentStatus(ports, getArtifact(ports, artifact));
  const { artifacts, errors } = ports.storage.scan();
  return {
    artifacts: artifacts.map((artifact) => agentStatus(ports, artifact)),
    errors,
  };
}

export function end(
  ports: LifecyclePorts,
  actor: Actor,
  { artifact, discard }: ArtifactSelection & { readonly discard?: boolean },
) {
  authorize('end', actor);
  const { artifact: next } = change(ports, getArtifact(ports, artifact), {
    type: 'end',
    discard,
  });
  return { ...agentStatus(ports, next!), ended: true as const };
}

export function clean(
  ports: LifecyclePorts,
  actor: Actor,
  { artifact }: Partial<ArtifactSelection>,
) {
  authorize('clean', actor);
  const artifacts = artifact
    ? [getArtifact(ports, artifact)]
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
  { artifact, attempt }: AttemptSelection,
) {
  authorize('release', actor);
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'release',
    attempt,
  });
  return agentStatus(ports, result.artifact!);
}

export function transfer(
  ports: LifecyclePorts,
  actor: Actor,
  { artifact, attempt, to }: AttemptSelection & { readonly to: string },
) {
  authorize('transfer', actor);
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'release',
    attempt,
    to,
  });
  return agentStatus(ports, result.artifact!);
}

export function query(
  ports: Pick<ApplicationPorts, 'storage'>,
  actor: Actor,
  { artifact, ...filter }: ArtifactSelection & QueryFilter,
) {
  authorize('query', actor);
  return queryView(getArtifact(ports, artifact), filter);
}

export function stop(
  { runtime }: Pick<ApplicationPorts, 'runtime'>,
  actor: Actor,
) {
  authorize('stop', actor);
  runtime.stop();
  return { stopped: true as const };
}
