import type { LiveSnapshot, OwnerSnapshot } from '@humagent/contracts/owner';

import {
  agentView,
  apply,
  type Artifact,
  ownerView,
  type WriteRequest,
} from '#artifact';
import { agentState } from '#artifact/views';
import { ensure } from '#errors';

import type { ApplicationPorts, ArtifactStorage, Waiters } from './ports';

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

export function publish(ports: ApplicationPorts, artifact: Artifact) {
  ports.notifications.publish(artifact.id, liveSnapshot(ports, artifact));
}

export type WriteInput<T extends WriteRequest['type']> = Omit<
  Extract<WriteRequest, { type: T }>,
  'type'
>;

export function persistChange<const I extends WriteRequest>(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: I,
) {
  const result = apply(artifact, input, ports.now());
  if (result.status === 'removed')
    ports.storage.remove(artifact.id, artifact.version);
  else if (result.artifact !== artifact)
    ports.storage.save(result.artifact, artifact.version);
  return result;
}

export function change<const I extends WriteRequest>(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: I,
) {
  const result = persistChange(ports, artifact, input);
  if (result.status === 'removed') ports.notifications.retire(artifact.id);
  else if (result.artifact !== artifact) publish(ports, result.artifact);
  return result;
}

export function updateOwner(
  ports: ApplicationPorts,
  artifact: Artifact,
  write: Extract<
    WriteRequest,
    { type: 'removeDraft' | 'setInstruction' | 'withdraw' | 'clean' }
  >,
) {
  return ownerSnapshot(ports, change(ports, artifact, write).artifact);
}

export function agentStatus(
  ports: { readonly waiters: Pick<Waiters, 'current'>; now(): number },
  artifact: Artifact,
) {
  return agentView(artifact, !!ports.waiters.current(artifact.id), ports.now());
}
