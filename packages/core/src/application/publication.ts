import type { OwnerInput, OwnerOutput } from '@humagent/contracts/capabilities';

import type { Artifact } from '#artifact';

import { deliver } from './acquisition';
import { change, ownerSnapshot, updateOwner } from './artifacts';
import type { ApplicationPorts } from './ports';

export function send(
  ports: ApplicationPorts,
  original: Artifact,
  input: OwnerInput<'send'>,
): OwnerOutput<'send'> {
  const { artifact, ...outcome } = change(ports, original, {
    ...input,
    type: 'send',
  });
  if (outcome.status === 'accepted') deliver(ports, artifact, false);
  return { ...ownerSnapshot(ports, artifact), ...outcome };
}

export function withdraw(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: OwnerInput<'withdraw'>,
) {
  return updateOwner(ports, artifact, { ...input, type: 'withdraw' });
}
