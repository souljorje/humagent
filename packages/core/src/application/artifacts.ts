import type { LiveSnapshot, OwnerSnapshot } from '@humagent/contracts/values';

import {
  apply,
  type Artifact,
  isIdleExpired,
  ownerView,
  type Write,
} from '#artifact';
import { agentState } from '#artifact/views';

import { type Actor, authorize, type Owner } from './access';
import { ensure, OperationError } from './errors';
import type { ApplicationPorts, ArtifactStorage } from './ports';

export function getArtifact(
  { storage }: { readonly storage: Pick<ArtifactStorage, 'load'> },
  id: string,
) {
  const artifact = storage.load(id);
  ensure(artifact, 'NOT_FOUND', 'Artifact not found');
  return artifact;
}

export function ownerArtifact(ports: ApplicationPorts, actor: Owner) {
  const artifact = getArtifact(ports, actor.artifact);
  ensure(
    artifact.sessionKey === actor.key,
    'FORBIDDEN',
    'This source binding has changed',
  );
  return artifact;
}

export function ownerSnapshot(artifact: Artifact): OwnerSnapshot {
  return { version: artifact.version, artifact: ownerView(artifact) };
}

export function view(ports: ApplicationPorts, actor: Actor) {
  authorize('view', actor);
  return ownerSnapshot(ownerArtifact(ports, actor));
}

function liveSnapshot(
  ports: ApplicationPorts,
  artifact: Artifact,
): LiveSnapshot {
  return {
    ...ownerSnapshot(artifact),
    agent: agentState(artifact, !!ports.waiters.current(artifact.id)),
  };
}

export function liveView(ports: ApplicationPorts, actor: Actor) {
  authorize('liveView', actor);
  const artifact = ports.storage.load(actor.artifact);
  if (artifact?.sessionKey === actor.key) return liveSnapshot(ports, artifact);
}

export function publish(ports: ApplicationPorts, artifact: Artifact) {
  ports.notifications.publish(artifact.id, liveSnapshot(ports, artifact));
}

export function sweepIdle(ports: ApplicationPorts) {
  const at = ports.now();
  for (const artifact of ports.storage.scan().artifacts) {
    const { id } = artifact;
    if (
      !isIdleExpired(artifact, at) ||
      ports.waiters.current(id) ||
      ports.notifications.viewing(id)
    )
      continue;
    ports.storage.remove(artifact);
    ports.notifications.retire(id);
  }
}

export type WriteInput<T extends Write['type']> = Omit<
  Extract<Write, { type: T }>,
  'type' | 'at'
>;
type WithoutTime<T = Write> = T extends Write ? Omit<T, 'at'> : never;

export function persistChange(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: WithoutTime,
) {
  const result = apply(artifact, { ...input, at: ports.now() });
  if (!result.ok) throw new OperationError(result.code, result.message);
  const next = result.artifact;
  if (!next) ports.storage.remove(artifact);
  else if (next !== artifact) ports.storage.save(next, artifact);
  return result;
}

export function change(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: WithoutTime,
) {
  const result = persistChange(ports, artifact, input);
  const next = result.artifact;
  if (!next) ports.notifications.retire(artifact.id);
  else if (next !== artifact) publish(ports, next);
  return result;
}
