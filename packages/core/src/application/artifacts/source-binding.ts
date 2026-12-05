import type { AgentInput } from '@humagent/contracts/capabilities';

import {
  committedProgress,
  persistArtifactTransition,
} from '#application/commit';
import type { ApplicationPorts, SourceBinding } from '#application/ports';
import { createArtifact, sourceIdentity } from '#artifact';
import { ensure } from '#errors';

import { requireArtifact } from './queries';

export function createBoundArtifact(
  ports: ApplicationPorts,
  binding: SourceBinding,
) {
  const artifact = createArtifact({
    ...binding,
    id: ports.ids.next(),
    sessionKey: ports.ids.credential(),
    createdAt: ports.now(),
  });
  ports.storage.save(artifact, undefined);
  return artifact;
}

export async function rebind(
  ports: ApplicationPorts,
  input: AgentInput<'rebind'>,
) {
  const binding = await ports.sources
    .resolve(input.source, input.network)
    .bind();
  const artifact = requireArtifact(ports, input.artifact);
  const bound = ports.storage.readArtifactBySource(binding.source);
  ensure(
    !bound || artifact.id === bound.id,
    'Source already belongs to another artifact',
    'INVALID_INPUT',
  );
  const { artifact: next } = persistArtifactTransition(ports, artifact, {
    type: 'rebind',
    ...binding,
    sessionKey: ports.ids.credential(),
  });
  ports.pages.close(artifact.id);
  return {
    source: sourceIdentity(next.source),
    progress: committedProgress(ports, next),
  };
}
