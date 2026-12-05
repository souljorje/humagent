import type { AgentInput } from '@humagent/contracts/capabilities';

import { agentStatus, requireArtifact } from '#application/artifacts/queries';
import { commitArtifact } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
export function report(
  ports: ApplicationPorts,
  { artifact, ...input }: AgentInput<'report'>,
) {
  const result = commitArtifact(ports, requireArtifact(ports, artifact), {
    type: 'report',
    ...input,
    responseId: ports.ids.next(),
    retentionMs: ports.completedRetentionMs,
  });
  return agentStatus(ports, result.artifact);
}

export function respond(
  ports: ApplicationPorts,
  { artifact, ...input }: AgentInput<'respond'>,
) {
  const result = commitArtifact(ports, requireArtifact(ports, artifact), {
    type: 'respond',
    ...input,
    responseId: ports.ids.next(),
  });
  return agentStatus(ports, result.artifact);
}
