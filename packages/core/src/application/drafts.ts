import { type Actor, authorize } from './access';
import { ensure } from './errors';
import type { ApplicationPorts } from './ports';
import {
  change,
  ownerArtifact,
  ownerSnapshot,
  type WriteInput,
} from './sessions';

type DraftPorts = Pick<
  ApplicationPorts,
  'storage' | 'notifications' | 'waiters' | 'now'
>;

export function saveDraft(
  ports: DraftPorts & Pick<ApplicationPorts, 'ids'>,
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

export function setMode(
  ports: DraftPorts,
  actor: Actor,
  input: WriteInput<'setMode'>,
) {
  authorize('setMode', actor);
  const { artifact } = change(ports, ownerArtifact(ports, actor), {
    ...input,
    type: 'setMode',
  });
  return ownerSnapshot(artifact!);
}

export function removeDraft(
  ports: DraftPorts,
  actor: Actor,
  input: WriteInput<'removeDraft'>,
) {
  authorize('removeDraft', actor);
  const { artifact } = change(ports, ownerArtifact(ports, actor), {
    ...input,
    type: 'removeDraft',
  });
  return ownerSnapshot(artifact!);
}

export function setInstruction(
  ports: DraftPorts,
  actor: Actor,
  input: WriteInput<'setInstruction'>,
) {
  authorize('setInstruction', actor);
  const { artifact } = change(ports, ownerArtifact(ports, actor), {
    ...input,
    type: 'setInstruction',
  });
  return ownerSnapshot(artifact!);
}
