import type { OwnerInput } from '@humagent/contracts/capabilities';

import { commitArtifact, ownerReplySnapshot } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import type { Artifact } from '#artifact';

export function saveDraft(
  ports: ApplicationPorts,
  original: Artifact,
  input: OwnerInput<'saveDraft'>,
) {
  const result = commitArtifact(ports, original, {
    ...input,
    type: 'saveDraft',
    id: ports.ids.next(),
  });
  return { ...ownerReplySnapshot(ports, result), reviewId: result.reviewId };
}
