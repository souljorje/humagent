import type { Input } from '@humagent/contracts/operations';
import type { Roles } from '@humagent/contracts/roles';

import { queryView } from '#artifact';

import { type Actor, authorize } from './access';
import { change, getArtifact, persistChange, publish } from './artifacts';
import { agentStatus } from './delivery';
import type { ApplicationPorts, ArtifactStorage, Waiters } from './ports';

export function status(
  ports: {
    readonly roles: Roles;
    now(): number;
    readonly storage: Pick<ArtifactStorage, 'load' | 'scan'>;
    readonly waiters: Pick<Waiters, 'current'>;
  },
  actor: Actor,
  { artifact }: Input<'status'>,
) {
  authorize(ports, 'status', actor);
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
  { artifact, discard }: Input<'end'>,
) {
  authorize(ports, 'end', actor);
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
  { artifact }: Input<'clean'>,
) {
  authorize(ports, 'clean', actor);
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
  {
    artifact,
    attempt,
    to,
  }: Input<'release'> & Partial<Pick<Input<'transfer'>, 'to'>>,
) {
  const { artifact: next } = persistChange(
    ports,
    getArtifact(ports, artifact),
    {
      type: 'release',
      attempt,
      replacement:
        to === undefined ? undefined : { id: to, receipt: ports.ids.next() },
    },
  );
  ports.waiters.current(artifact)?.resolve({ status: 'interrupted', artifact });
  publish(ports, next!);
  return agentStatus(ports, next!);
}

export function release(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'release'>,
) {
  authorize(ports, 'release', actor);
  return releaseAttempt(ports, {
    artifact: input.artifact,
    attempt: input.attempt,
  });
}

export function transfer(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'transfer'>,
) {
  authorize(ports, 'transfer', actor);
  return releaseAttempt(ports, input);
}

export function query(
  ports: ApplicationPorts,
  actor: Actor,
  { artifact, ...filter }: Input<'query'>,
) {
  authorize(ports, 'query', actor);
  return queryView(getArtifact(ports, artifact), filter, ports.now());
}

export function stop(ports: ApplicationPorts, actor: Actor) {
  authorize(ports, 'stop', actor);
  ports.runtime.stop();
  return { stopped: true as const };
}
