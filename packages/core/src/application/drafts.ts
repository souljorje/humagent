import type { Input, Output } from '@humagent/contracts/operations';
import { ALREADY_PROCESSED } from '@humagent/shared';

import { ensure } from '#errors';

import { type Actor, authorize } from './access';
import {
  change,
  ownerArtifact,
  ownerSnapshot,
  type WriteInput,
} from './artifacts';
import { deliver } from './delivery';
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
  return { ...ownerSnapshot(ports, artifact!), reviewId };
}

type OwnerWrite =
  | ({ readonly type: 'setMode' } & WriteInput<'setMode'>)
  | ({ readonly type: 'removeDraft' } & WriteInput<'removeDraft'>)
  | ({ readonly type: 'setInstruction' } & WriteInput<'setInstruction'>)
  | ({ readonly type: 'withdraw' } & Input<'withdraw'>)
  | { readonly type: 'clean'; readonly completedOnly: true };

function ownerWrite(ports: ApplicationPorts, actor: Actor, write: OwnerWrite) {
  authorize(
    ports,
    write.type === 'clean' ? 'clearCompleted' : write.type,
    actor,
  );
  const { artifact } = change(ports, ownerArtifact(ports, actor), write);
  return ownerSnapshot(ports, artifact!);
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

export function withdraw(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'withdraw'>,
) {
  return ownerWrite(ports, actor, { ...input, type: 'withdraw' });
}

export function reply(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'reply'>,
): Output<'reply'> {
  authorize(ports, 'reply', actor);
  const original = ownerArtifact(ports, actor);
  const { artifact, alreadyProcessed } = change(ports, original, {
    ...input,
    type: 'reply',
  });
  if (artifact !== original) deliver(ports, artifact!, false);
  return {
    ...ownerSnapshot(ports, artifact!),
    status: alreadyProcessed ? ALREADY_PROCESSED : ('accepted' as const),
  };
}
