import { ownerSnapshot, watchSnapshot } from '#application/artifacts/queries';
import { apply, type Artifact, type WriteRequest } from '#artifact';

import type { ApplicationPorts } from './ports';

export function publish(ports: ApplicationPorts, artifact: Artifact) {
  ports.notifications.publish(artifact.id, watchSnapshot(ports, artifact));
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
  if (result.artifact !== artifact)
    ports.storage.save(result.artifact, artifact.version);
  return result;
}

export function change<const I extends WriteRequest>(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: I,
) {
  const result = persistChange(ports, artifact, input);
  if (result.artifact !== artifact) publish(ports, result.artifact);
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
