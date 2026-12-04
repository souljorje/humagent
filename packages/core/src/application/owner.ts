import { clearCompleted } from '#application/artifacts/cleanup';
import {
  getArtifact,
  liveSnapshot,
  ownerSnapshot,
} from '#application/artifacts/queries';
import { reply } from '#application/feedback/clarification';
import {
  confirm,
  lookupConfirmation,
} from '#application/feedback/confirmation';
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

function ownerArtifact(ports: ApplicationPorts, actor: Owner) {
  const artifact = getArtifact(ports, actor.artifact);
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
    run(ports, ownerArtifact(ports, actor), input);
}

export const owner = {
  saveDraft: scoped(saveDraft),
  confirm: scoped(confirm),
  lookupConfirmation: scoped(lookupConfirmation),
  removeDraft: scoped(removeDraft),
  setInstruction: scoped(setInstruction),
  send: scoped(send),
  reply: scoped(reply),
  withdraw: scoped(withdraw),
  clearCompleted: scoped(clearCompleted),
  view: scoped(ownerSnapshot),
};

export function liveView(ports: ApplicationPorts, actor: Owner) {
  const artifact = ports.storage.load(actor.artifact);
  if (artifact?.sessionKey === actor.key) return liveSnapshot(ports, artifact);
}
