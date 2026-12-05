import type { AgentInput } from '@humagent/contracts/capabilities';
import type { OwnerSnapshot, WatchSnapshot } from '@humagent/contracts/owner';

import type {
  ApplicationPorts,
  ArtifactStorage,
  Listeners,
} from '#application/ports';
import { agentView, type Artifact, ownerView, queryView } from '#artifact';
import { projectAgentState } from '#artifact/projections';
import { ensure } from '#errors';

export function requireArtifact(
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

export function watchSnapshot(
  ports: ApplicationPorts,
  artifact: Artifact,
): WatchSnapshot {
  return {
    ...ownerSnapshot(ports, artifact),
    agent: projectAgentState(artifact, !!ports.listeners.current(artifact.id)),
  };
}

export function agentStatus(
  ports: { readonly listeners: Pick<Listeners, 'current'>; now(): number },
  artifact: Artifact,
) {
  return agentView(
    artifact,
    !!ports.listeners.current(artifact.id),
    ports.now(),
  );
}

export function status(
  ports: {
    now(): number;
    readonly storage: Pick<ArtifactStorage, 'load' | 'scan'>;
    readonly listeners: Pick<Listeners, 'current'>;
  },
  { artifact }: AgentInput<'status'>,
) {
  const { artifacts, errors } = artifact
    ? { artifacts: [requireArtifact(ports, artifact)], errors: [] }
    : ports.storage.scan();
  return {
    artifacts: artifacts.map((artifact) => agentStatus(ports, artifact)),
    errors,
  };
}

export function query(
  ports: ApplicationPorts,
  { artifact, ...filter }: AgentInput<'query'>,
) {
  return queryView(requireArtifact(ports, artifact), filter, ports.now());
}
