import type { OwnerInput } from '@humagent/contracts/capabilities';

import type { ApplicationPorts } from '#application/ports';
import {
  type Artifact,
  ensureOperationTime,
  findConfirmation as find,
} from '#artifact';

export function findConfirmation(
  ports: ApplicationPorts,
  artifact: Artifact,
  { operation }: OwnerInput<'findConfirmation'>,
) {
  const at = ports.now();
  ensureOperationTime(operation, at);
  return find(artifact, operation, at);
}
