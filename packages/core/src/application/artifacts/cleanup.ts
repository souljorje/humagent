import type { AgentInput } from '@humagent/contracts/capabilities';

import { commitArtifact, updateOwner } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import type { Artifact } from '#artifact';

import { requireArtifact } from './queries';

export function clean(
  ports: ApplicationPorts,
  { artifact }: AgentInput<'clean'>,
) {
  const artifacts = artifact
    ? [requireArtifact(ports, artifact)]
    : ports.storage.scan().artifacts;
  let removed = 0;
  for (const artifact of artifacts) {
    removed += commitArtifact(ports, artifact, { type: 'clean' }).removed;
  }
  return { removed };
}

export function expireArtifacts(ports: ApplicationPorts) {
  for (const artifact of ports.storage.scan().artifacts)
    commitArtifact(ports, artifact, { type: 'expire' });
}

export function clearCompleted(ports: ApplicationPorts, artifact: Artifact) {
  return updateOwner(ports, artifact, { type: 'clean', completedOnly: true });
}
