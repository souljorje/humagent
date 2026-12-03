import { type Actor, authorize } from './access';
import { ensure } from './errors';
import type { ApplicationPorts } from './ports';
import {
  change,
  ownerSession,
  ownerSnapshot,
  type WriteInput,
} from './sessions';

export function saveDraft(
  ports: ApplicationPorts,
  actor: Actor,
  input: Omit<WriteInput<'saveDraft'>, 'id'>,
) {
  authorize('saveDraft', actor);
  const { snapshot, reviewId } = change(ports, ownerSession(ports, actor), {
    ...input,
    type: 'saveDraft',
    id: ports.newId(),
  });
  ensure(reviewId, 'INTERNAL_ERROR', 'The saved draft has no ID');
  return { ...ownerSnapshot(snapshot), reviewId };
}

export function editDraft(
  ports: ApplicationPorts,
  actor: Actor,
  input: WriteInput<'editDraft'>,
) {
  authorize('editDraft', actor);
  const { snapshot } = change(ports, ownerSession(ports, actor), {
    ...input,
    type: 'editDraft',
  });
  return ownerSnapshot(snapshot);
}

export function removeDraft(
  ports: ApplicationPorts,
  actor: Actor,
  input: WriteInput<'removeDraft'>,
) {
  authorize('removeDraft', actor);
  const { snapshot } = change(ports, ownerSession(ports, actor), {
    ...input,
    type: 'removeDraft',
  });
  return ownerSnapshot(snapshot);
}

export function setInstruction(
  ports: ApplicationPorts,
  actor: Actor,
  input: WriteInput<'setInstruction'>,
) {
  authorize('setInstruction', actor);
  const { snapshot } = change(ports, ownerSession(ports, actor), {
    ...input,
    type: 'setInstruction',
  });
  return ownerSnapshot(snapshot);
}
