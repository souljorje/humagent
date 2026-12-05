import type { AgentInput } from '@humagent/contracts/capabilities';

import { commitArtifact } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';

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
