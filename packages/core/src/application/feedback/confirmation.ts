import type { OwnerInput, OwnerOutput } from '@humagent/contracts/capabilities';

import { ownerSnapshot } from '#application/artifacts/queries';
import { change } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import { deliver } from '#application/processing/acquisition';
import { type Artifact, lookupConfirmation as lookup } from '#artifact';

export function lookupConfirmation(
  ports: ApplicationPorts,
  artifact: Artifact,
  { operation }: OwnerInput<'lookupConfirmation'>,
) {
  return lookup(artifact, operation, ports.now());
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
