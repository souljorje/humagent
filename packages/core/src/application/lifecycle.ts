import type { QueryFilter } from '@humagent/contracts/values';

import { queryView } from '#artifact';

import { type Actor, authorize } from './access';
import { change, getArtifact, persistChange, publish } from './artifacts';
import { agentStatus } from './delivery';
import type { ApplicationPorts, ArtifactStorage, Waiters } from './ports';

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
  ports: ApplicationPorts,
  actor: Actor,
  { artifact, discard }: ArtifactSelection & { readonly discard?: boolean },
) {
  authorize('end', actor);
  const { artifact: next } = persistChange(
    ports,
    getArtifact(ports, artifact),
    {
      type: 'end',
      discard,
    },
  );
  ports.waiters.current(artifact)?.resolve({ status: 'ended', artifact });
  publish(ports, next!);
  return { ...agentStatus(ports, next!), ended: true as const };
}

export function clean(
  ports: ApplicationPorts,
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

function releaseAttempt(
  ports: ApplicationPorts,
  { artifact, attempt, to }: AttemptSelection & { readonly to?: string },
) {
  const { artifact: next } = persistChange(
    ports,
    getArtifact(ports, artifact),
    {
      type: 'release',
      attempt,
      to,
    },
  );
  ports.waiters.current(artifact)?.resolve({ status: 'interrupted', artifact });
  publish(ports, next!);
  return agentStatus(ports, next!);
}

export function release(
  ports: ApplicationPorts,
  actor: Actor,
  input: AttemptSelection,
) {
  authorize('release', actor);
  return releaseAttempt(ports, {
    artifact: input.artifact,
    attempt: input.attempt,
  });
}

export function transfer(
  ports: ApplicationPorts,
  actor: Actor,
  input: AttemptSelection & { readonly to: string },
) {
  authorize('transfer', actor);
  return releaseAttempt(ports, input);
}

export function query(
  ports: ApplicationPorts,
  actor: Actor,
  { artifact, ...filter }: ArtifactSelection & QueryFilter,
) {
  authorize('query', actor);
  return queryView(getArtifact(ports, artifact), filter);
}

export function stop({ runtime }: ApplicationPorts, actor: Actor) {
  authorize('stop', actor);
  runtime.stop();
  return { stopped: true as const };
}
