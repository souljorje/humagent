import type { AgentInput } from '@humagent/contracts/capabilities';

import { agentStatus, getArtifact } from '#application/artifacts/queries';
import { change } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import { ensure } from '#errors';

function selectItem(review?: string, instruction?: string) {
  if (review && !instruction) return { kind: 'review' as const, id: review };
  ensure(instruction && !review, 'Specify one review or instruction');
  return { kind: 'instruction' as const, id: instruction };
}

export function report(
  ports: ApplicationPorts,
  { artifact, review, instruction, ...input }: AgentInput<'report'>,
) {
  const item = selectItem(review, instruction);
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'report',
    ...input,
    item,
    responseId: ports.ids.next(),
    retentionMs: ports.completedRetentionMs,
  });
  return agentStatus(ports, result.artifact);
}

export function respond(
  ports: ApplicationPorts,
  { artifact, review, instruction, ...input }: AgentInput<'respond'>,
) {
  const item = selectItem(review, instruction);
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'respond',
    ...input,
    item,
    responseId: ports.ids.next(),
  });
  return agentStatus(ports, result.artifact);
}
