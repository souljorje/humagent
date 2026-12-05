import type { OwnerInput, OwnerOutput } from '@humagent/contracts/capabilities';

import { ownerSnapshot } from '#application/artifacts/queries';
import { change } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import { deliver } from '#application/processing/acquisition';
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

export function confirm(
  ports: ApplicationPorts,
  original: Artifact,
  input: OwnerInput<'confirm'>,
): OwnerOutput<'confirm'> {
  const { artifact, ...outcome } = change(ports, original, {
    ...input,
    type: 'confirm',
  });
  if (outcome.status === 'accepted' && outcome.intent === 'publish')
    deliver(ports, artifact, false);
  return { ...ownerSnapshot(ports, artifact), ...outcome };
}
