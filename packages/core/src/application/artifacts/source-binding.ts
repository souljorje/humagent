import type { AgentInput } from '@humagent/contracts/capabilities';

import { persistChange } from '#application/commit';
import type { ApplicationPorts, SourceBinding } from '#application/ports';
import { createArtifact } from '#artifact';
import { ensure } from '#errors';

import { agentStatus, getArtifact } from './queries';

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
  const artifact = getArtifact(ports, input.artifact);
  const bound = ports.storage.findBySource(binding.source);
  ensure(
    !bound || artifact.id === bound.id,
    'Source already belongs to another artifact',
    'INVALID_INPUT',
  );
  const result = persistChange(ports, artifact, {
    type: 'rebind',
    ...binding,
    sessionKey: ports.ids.credential(),
  });
  ports.notifications.retire(artifact.id);
  return agentStatus(ports, result.artifact);
}
