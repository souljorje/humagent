import type { LiveSnapshot, OwnerSnapshot } from '@humagent/contracts/schemas';

import { apply, type Artifact, ownerView, type WriteRequest } from '#artifact';
import { agentState } from '#artifact/views';
import { ensure } from '#errors';

import { type Actor, authorize, type Owner } from './access';
import type { ApplicationPorts, ArtifactStorage } from './ports';

export function getArtifact(
  { storage }: { readonly storage: Pick<ArtifactStorage, 'load'> },
  id: string,
) {
  const artifact = storage.load(id);
  ensure(artifact, 'Artifact not found', 'NOT_FOUND');
  return artifact;
}

export function ownerArtifact(ports: ApplicationPorts, actor: Owner) {
  const artifact = getArtifact(ports, actor.artifact);
  ensure(
    artifact.sessionKey === actor.key,
    'This source binding has changed',
    'FORBIDDEN',
  );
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

export function view(ports: ApplicationPorts, actor: Actor) {
  authorize(ports, 'view', actor);
  return ownerSnapshot(ports, ownerArtifact(ports, actor));
}

function liveSnapshot(
  ports: ApplicationPorts,
  artifact: Artifact,
): LiveSnapshot {
  return {
    ...ownerSnapshot(ports, artifact),
    agent: agentState(artifact, !!ports.waiters.current(artifact.id)),
  };
}

export function liveView(ports: ApplicationPorts, actor: Actor) {
  authorize(ports, 'liveView', actor);
  const artifact = ports.storage.load(actor.artifact);
  if (artifact?.sessionKey === actor.key) return liveSnapshot(ports, artifact);
}

export function publish(ports: ApplicationPorts, artifact: Artifact) {
  ports.notifications.publish(artifact.id, liveSnapshot(ports, artifact));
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
  if (result.status === 'removed') ports.storage.remove(artifact);
  else if (result.artifact !== artifact)
    ports.storage.save(result.artifact, artifact);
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
