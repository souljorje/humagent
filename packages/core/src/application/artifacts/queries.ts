import type { AgentInput } from '@humagent/contracts/capabilities';
import type { LiveSnapshot, OwnerSnapshot } from '@humagent/contracts/owner';

import type {
  ApplicationPorts,
  ArtifactStorage,
  Waiters,
} from '#application/ports';
import { agentView, type Artifact, ownerView, queryView } from '#artifact';
import { agentState } from '#artifact/projections';
import { ensure } from '#errors';

export function getArtifact(
  { storage }: { readonly storage: Pick<ArtifactStorage, 'load'> },
  id: string,
) {
  const artifact = storage.load(id);
  ensure(artifact, 'Artifact not found', 'NOT_FOUND');
  return artifact;
}

export function ownerSnapshot(
  ports: Pick<ApplicationPorts, 'now'>,
  artifact: Artifact,
): OwnerSnapshot {
  return {
    version: artifact.version,
    artifact: ownerView(artifact, ports.now()),
  };
}

export function liveSnapshot(
  ports: ApplicationPorts,
  artifact: Artifact,
): LiveSnapshot {
  return {
    ...ownerSnapshot(ports, artifact),
    agent: agentState(artifact, !!ports.waiters.current(artifact.id)),
  };
}

export function agentStatus(
  ports: { readonly waiters: Pick<Waiters, 'current'>; now(): number },
  artifact: Artifact,
) {
  return agentView(artifact, !!ports.waiters.current(artifact.id), ports.now());
}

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

export function query(
  ports: ApplicationPorts,
  { artifact, ...filter }: AgentInput<'query'>,
) {
  return queryView(getArtifact(ports, artifact), filter, ports.now());
}
