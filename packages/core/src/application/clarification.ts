import type { OwnerInput, OwnerOutput } from '@humagent/contracts/capabilities';

import type { Artifact } from '#artifact';

import { deliver } from './acquisition';
import { change, ownerSnapshot } from './artifacts';
import type { ApplicationPorts } from './ports';

export function reply(
  ports: ApplicationPorts,
  original: Artifact,
  input: OwnerInput<'reply'>,
): OwnerOutput<'reply'> {
  const { artifact, ...outcome } = change(ports, original, {
    ...input,
    type: 'reply',
  });
  if (outcome.status === 'accepted') deliver(ports, artifact, false);
  return { ...ownerSnapshot(ports, artifact), ...outcome };
}
