import type { AgentInput } from '@humagent/contracts/capabilities';

import { change, updateOwner } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import type { Artifact } from '#artifact';

import { getArtifact } from './queries';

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

export function expireArtifacts(ports: ApplicationPorts) {
  for (const artifact of ports.storage.scan().artifacts)
    change(ports, artifact, { type: 'expire' });
}

export function clearCompleted(ports: ApplicationPorts, artifact: Artifact) {
  return updateOwner(ports, artifact, { type: 'clean', completedOnly: true });
}
