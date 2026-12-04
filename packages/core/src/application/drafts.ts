import type { OwnerInput } from '@humagent/contracts/capabilities';

import type { Artifact } from '#artifact';

import { change, ownerSnapshot, updateOwner } from './artifacts';
import type { ApplicationPorts } from './ports';

export function saveDraft(
  ports: ApplicationPorts,
  original: Artifact,
  input: OwnerInput<'saveDraft'>,
) {
  const { artifact, reviewId } = change(ports, original, {
    ...input,
    type: 'saveDraft',
    id: ports.ids.next(),
  });
  return { ...ownerSnapshot(ports, artifact), reviewId };
}

export function removeDraft(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: OwnerInput<'removeDraft'>,
) {
  return updateOwner(ports, artifact, { ...input, type: 'removeDraft' });
}

export function setInstruction(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: OwnerInput<'setInstruction'>,
) {
  return updateOwner(ports, artifact, { ...input, type: 'setInstruction' });
}
