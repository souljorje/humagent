import type { AgentInput } from '@humagent/contracts/capabilities';

import { requireArtifact } from '#application/artifacts/queries';
import { commitArtifact, committedProgress } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import { reviewStateView } from '#artifact/projections';

function reviewWriteResult(
  ports: ApplicationPorts,
  { artifact, snapshot }: ReturnType<typeof commitArtifact>,
  review: string,
) {
  // The write already checked expiry. A successful reply keeps the committed state.
  const entry = artifact.reviews.find(({ id }) => id === review)!;
  return {
    review: entry.id,
    state: reviewStateView(entry),
    progress: committedProgress(ports, artifact, snapshot),
  };
}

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
  return reviewWriteResult(ports, result, input.review);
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
  return reviewWriteResult(ports, result, input.review);
}
