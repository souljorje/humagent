import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { OwnerSnapshot } from '@humagent/contracts/owner';

import { clearCompleted } from '#application/artifacts/cleanup';
import {
  ownerSnapshot,
  requireArtifact,
  watchSnapshot,
} from '#application/artifacts/queries';
import { reply } from '#application/feedback/clarification';
import { confirm, findConfirmation } from '#application/feedback/confirmation';
import {
  removeDraft,
  saveDraft,
  setInstruction,
} from '#application/feedback/drafts';
import { send } from '#application/feedback/publication';
import { withdraw } from '#application/feedback/withdrawal';
import type { Artifact } from '#artifact';
import { ensure } from '#errors';

import type { Owner } from './authorization';
import type { ApplicationPorts } from './ports';

function requireOwnerArtifact(ports: ApplicationPorts, actor: Owner) {
  const artifact = requireArtifact(ports, actor.artifact);
  ensure(
    artifact.sessionKey === actor.key,
    'This source binding has changed',
    'FORBIDDEN',
  );
  return artifact;
}

function scoped<I, O>(
  run: (ports: ApplicationPorts, artifact: Artifact, input: I) => O,
) {
  return (ports: ApplicationPorts, actor: Owner, input: I) =>
    run(ports, requireOwnerArtifact(ports, actor), input);
}

export const owner = {
  saveDraft: scoped(saveDraft),
  confirm: scoped(confirm),
  findConfirmation: scoped(findConfirmation),
  removeDraft: scoped(removeDraft),
  setInstruction: scoped(setInstruction),
  send: scoped(send),
  reply: scoped(reply),
  withdraw: scoped(withdraw),
  clearCompleted: scoped<OwnerInput<'clearCompleted'>, OwnerSnapshot>(
    clearCompleted,
  ),
  view: scoped<OwnerInput<'view'>, OwnerSnapshot>(ownerSnapshot),
};

export function watch(ports: ApplicationPorts, actor: Owner) {
  const artifact = ports.storage.load(actor.artifact);
  if (artifact?.sessionKey === actor.key) return watchSnapshot(ports, artifact);
}
