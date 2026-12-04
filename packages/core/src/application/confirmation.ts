import type { OwnerInput, OwnerOutput } from '@humagent/contracts/capabilities';

import type { Artifact } from '#artifact';

import { deliver } from './acquisition';
import { change, ownerSnapshot } from './artifacts';
import type { ApplicationPorts } from './ports';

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
