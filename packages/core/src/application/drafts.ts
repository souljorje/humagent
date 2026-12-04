import type { Input } from '@humagent/contracts/operations';

import { ensure } from '#errors';

import { type Actor, authorize } from './access';
import {
  change,
  ownerArtifact,
  ownerSnapshot,
  type WriteInput,
} from './artifacts';
import type { ApplicationPorts } from './ports';

export function saveDraft(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'saveDraft'>,
) {
  authorize(ports, 'saveDraft', actor);
  const { artifact, reviewId } = change(ports, ownerArtifact(ports, actor), {
    ...input,
    type: 'saveDraft',
    id: ports.ids.next(),
  });
  ensure(reviewId, 'The saved draft has no ID', 'INTERNAL_ERROR');
  return { ...ownerSnapshot(artifact!), reviewId };
}

type OwnerWrite =
  | ({ readonly type: 'setMode' } & WriteInput<'setMode'>)
  | ({ readonly type: 'removeDraft' } & WriteInput<'removeDraft'>)
  | ({ readonly type: 'setInstruction' } & WriteInput<'setInstruction'>)
  | { readonly type: 'clean'; readonly completedOnly: true };

function ownerWrite(ports: ApplicationPorts, actor: Actor, write: OwnerWrite) {
  authorize(
    ports,
    write.type === 'clean' ? 'clearCompleted' : write.type,
    actor,
  );
  const { artifact } = change(ports, ownerArtifact(ports, actor), write);
  return ownerSnapshot(artifact!);
}

export function setMode(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'setMode'>,
) {
  return ownerWrite(ports, actor, { ...input, type: 'setMode' });
}

export function removeDraft(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'removeDraft'>,
) {
  return ownerWrite(ports, actor, { ...input, type: 'removeDraft' });
}

export function setInstruction(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'setInstruction'>,
) {
  return ownerWrite(ports, actor, { ...input, type: 'setInstruction' });
}

export function clearCompleted(ports: ApplicationPorts, actor: Actor) {
  return ownerWrite(ports, actor, { type: 'clean', completedOnly: true });
}
