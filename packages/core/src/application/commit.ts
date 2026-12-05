import { ownerSnapshot, watchSnapshot } from '#application/artifacts/queries';
import { apply, type Artifact, type WriteRequest } from '#artifact';

import type { ApplicationPorts } from './ports';

export function notifyWatchers(ports: ApplicationPorts, artifact: Artifact) {
  ports.pages.notifyWatchers(artifact.id, watchSnapshot(ports, artifact));
}

export type WriteInput<T extends WriteRequest['type']> = Omit<
  Extract<WriteRequest, { type: T }>,
  'type'
>;

export function persistArtifactTransition<const I extends WriteRequest>(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: I,
) {
  const result = apply(artifact, input, ports.now());
  if (result.artifact !== artifact)
    ports.storage.save(result.artifact, artifact.version);
  return result;
}

export function commitArtifact<const I extends WriteRequest>(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: I,
) {
  const result = persistArtifactTransition(ports, artifact, input);
  if (result.artifact !== artifact) notifyWatchers(ports, result.artifact);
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
  return ownerSnapshot(ports, commitArtifact(ports, artifact, write).artifact);
}
