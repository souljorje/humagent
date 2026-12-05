import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { OwnerSnapshot } from '@humagent/contracts/owner';

import {
  ownerSnapshot,
  requireArtifact,
  watchSnapshot,
} from '#application/artifacts/queries';
import { findConfirmation } from '#application/feedback/confirmation';
import { saveDraft } from '#application/feedback/drafts';
import {
  acceptOwnerWrite,
  ownerWrite,
} from '#application/feedback/owner-writes';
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
  confirm: scoped((ports, artifact, input: OwnerInput<'confirm'>) =>
    acceptOwnerWrite(ports, artifact, { ...input, type: 'confirm' }),
  ),
  findConfirmation: scoped(findConfirmation),
  removeDraft: scoped(ownerWrite('removeDraft')),
  setInstruction: scoped(ownerWrite('setInstruction')),
  send: scoped((ports, artifact, input: OwnerInput<'send'>) =>
    acceptOwnerWrite(ports, artifact, {
      ...input,
      type: 'send',
      instructionId: artifact.instruction.trim() ? ports.ids.next() : undefined,
    }),
  ),
  reply: scoped((ports, artifact, input: OwnerInput<'reply'>) =>
    acceptOwnerWrite(ports, artifact, { ...input, type: 'reply' }),
  ),
  withdraw: scoped(ownerWrite('withdraw')),
  clearCompleted: scoped<OwnerInput<'clearCompleted'>, OwnerSnapshot>(
    ownerWrite('clean', { completedOnly: true }),
  ),
  view: scoped<OwnerInput<'view'>, OwnerSnapshot>(ownerSnapshot),
};

export function watch(ports: ApplicationPorts, actor: Owner) {
  const artifact = ports.storage.load(actor.artifact);
  if (artifact?.sessionKey === actor.key) return watchSnapshot(ports, artifact);
}
