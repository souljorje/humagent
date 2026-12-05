import type { OwnerInput, OwnerOutput } from '@humagent/contracts/capabilities';

import { ownerSnapshot } from '#application/artifacts/queries';
import { commitArtifact } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import { deliver } from '#application/processing/acquisition';
import type { Artifact } from '#artifact';

export function send(
  ports: ApplicationPorts,
  original: Artifact,
  input: OwnerInput<'send'>,
): OwnerOutput<'send'> {
  const { artifact, ...outcome } = commitArtifact(ports, original, {
    ...input,
    type: 'send',
    instructionId: original.instruction.trim() ? ports.ids.next() : undefined,
  });
  if (outcome.status === 'accepted') deliver(ports, artifact, false);
  return { ...ownerSnapshot(ports, artifact), ...outcome };
}
