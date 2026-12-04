import type { AgentInput } from '@humagent/contracts/capabilities';

import { agentStatus, getArtifact } from '#application/artifacts/queries';
import { change } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
export function report(
  ports: ApplicationPorts,
  { artifact, ...input }: AgentInput<'report'>,
) {
  const result = change(ports, getArtifact(ports, artifact), {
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
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'respond',
    ...input,
    responseId: ports.ids.next(),
  });
  return agentStatus(ports, result.artifact);
}
