import { type Actor, authorize } from './access';
import {
  change,
  ownerArtifact,
  ownerSnapshot,
  type WriteInput,
} from './artifacts';
import { ensure } from './errors';
import type { ApplicationPorts } from './ports';

export function saveDraft(
  ports: ApplicationPorts,
  actor: Actor,
  input: Omit<WriteInput<'saveDraft'>, 'id'>,
) {
  authorize('saveDraft', actor);
  const { artifact, reviewId } = change(ports, ownerArtifact(ports, actor), {
    ...input,
    type: 'saveDraft',
    id: ports.ids.next(),
  });
  ensure(reviewId, 'INTERNAL_ERROR', 'The saved draft has no ID');
  return { ...ownerSnapshot(artifact!), reviewId };
}

type OwnerWrite =
  | ({ readonly type: 'setMode' } & WriteInput<'setMode'>)
  | ({ readonly type: 'removeDraft' } & WriteInput<'removeDraft'>)
  | ({ readonly type: 'setInstruction' } & WriteInput<'setInstruction'>)
  | { readonly type: 'clean'; readonly completedOnly: true };

function ownerWrite(ports: ApplicationPorts, actor: Actor, write: OwnerWrite) {
  authorize(write.type === 'clean' ? 'clearCompleted' : write.type, actor);
  const { artifact } = change(ports, ownerArtifact(ports, actor), write);
  return ownerSnapshot(artifact!);
}

export function setMode(
  ports: ApplicationPorts,
  actor: Actor,
  input: WriteInput<'setMode'>,
) {
  return ownerWrite(ports, actor, { ...input, type: 'setMode' });
}

export function removeDraft(
  ports: ApplicationPorts,
  actor: Actor,
  input: WriteInput<'removeDraft'>,
) {
  return ownerWrite(ports, actor, { ...input, type: 'removeDraft' });
}

export function setInstruction(
  ports: ApplicationPorts,
  actor: Actor,
  input: WriteInput<'setInstruction'>,
) {
  return ownerWrite(ports, actor, { ...input, type: 'setInstruction' });
}

export function clearCompleted(ports: ApplicationPorts, actor: Actor) {
  return ownerWrite(ports, actor, { type: 'clean', completedOnly: true });
}
