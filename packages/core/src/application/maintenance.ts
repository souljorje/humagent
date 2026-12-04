import type { AgentInput } from '@humagent/contracts/capabilities';

import { type Artifact, queryView } from '#artifact';

import { agentStatus, change, getArtifact, updateOwner } from './artifacts';
import type { ApplicationPorts, ArtifactStorage, Waiters } from './ports';

export function status(
  ports: {
    now(): number;
    readonly storage: Pick<ArtifactStorage, 'load' | 'scan'>;
    readonly waiters: Pick<Waiters, 'current'>;
  },
  { artifact }: AgentInput<'status'>,
) {
  if (artifact) return agentStatus(ports, getArtifact(ports, artifact));
  const { artifacts, errors } = ports.storage.scan();
  return {
    artifacts: artifacts.map((artifact) => agentStatus(ports, artifact)),
    errors,
  };
}

export function clean(
  ports: ApplicationPorts,
  { artifact }: AgentInput<'clean'>,
) {
  const artifacts = artifact
    ? [getArtifact(ports, artifact)]
    : ports.storage.scan().artifacts;
  let removed = 0;
  for (const artifact of artifacts) {
    removed += change(ports, artifact, { type: 'clean' }).removed;
  }
  return { removed };
}

export function query(
  ports: ApplicationPorts,
  { artifact, ...filter }: AgentInput<'query'>,
) {
  return queryView(getArtifact(ports, artifact), filter, ports.now());
}

export function stop(ports: ApplicationPorts) {
  ports.runtime.stop();
  return { stopped: true as const };
}

export function sweepArtifacts(ports: ApplicationPorts) {
  for (const artifact of ports.storage.scan().artifacts) {
    const { id } = artifact;
    change(ports, artifact, {
      type: 'sweep',
      protected:
        !!ports.waiters.current(id) || ports.notifications.pageBound(id),
    });
  }
}

export function clearCompleted(ports: ApplicationPorts, artifact: Artifact) {
  return updateOwner(ports, artifact, { type: 'clean', completedOnly: true });
}
