import type { OwnerInput } from '@humagent/contracts/capabilities';

import { updateOwner } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import type { Artifact } from '#artifact';

export function withdraw(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: OwnerInput<'withdraw'>,
) {
  return updateOwner(ports, artifact, { ...input, type: 'withdraw' });
}
