import type { Artifact } from '#artifact';
import { ensure } from '#errors';

import type { Owner } from './access';
import { getArtifact, liveSnapshot, ownerSnapshot } from './artifacts';
import { reply } from './clarification';
import { confirm, lookupConfirmation } from './confirmation';
import { removeDraft, saveDraft, setInstruction } from './drafts';
import { clearCompleted } from './maintenance';
import type { ApplicationPorts } from './ports';
import { send, withdraw } from './publication';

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
