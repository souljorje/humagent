import type { OwnerInput, OwnerOutput } from '@humagent/contracts/capabilities';

import { ownerSnapshot } from '#application/artifacts/queries';
import { commitArtifact } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import { deliver } from '#application/processing/acquisition';
import type { Artifact } from '#artifact';

export function reply(
  ports: ApplicationPorts,
  original: Artifact,
  input: OwnerInput<'reply'>,
): OwnerOutput<'reply'> {
  const { artifact, ...outcome } = commitArtifact(ports, original, {
    ...input,
    type: 'reply',
  });
  if (outcome.status === 'accepted') deliver(ports, artifact, false);
  return { ...ownerSnapshot(ports, artifact), ...outcome };
}
