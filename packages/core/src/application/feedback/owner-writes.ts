import type { OwnerOutput } from '@humagent/contracts/capabilities';

import {
  commitArtifact,
  ownerReplySnapshot,
  type WriteInput,
} from '#application/commit';
import type { ApplicationPorts } from '#application/ports';
import { deliver } from '#application/processing/acquisition';
import type { Artifact, WriteRequest } from '#artifact';

type AcceptanceWrite = Extract<
  WriteRequest,
  { type: 'send' | 'confirm' | 'reply' }
>;

export function acceptOwnerWrite<W extends AcceptanceWrite>(
  ports: ApplicationPorts,
  artifact: Artifact,
  write: W,
): OwnerOutput<W['type']>;
export function acceptOwnerWrite(
  ports: ApplicationPorts,
  artifact: Artifact,
  write: AcceptanceWrite,
): OwnerOutput<AcceptanceWrite['type']> {
  const {
    artifact: next,
    snapshot,
    ...outcome
  } = commitArtifact(ports, artifact, write);
  if (
    outcome.status === 'accepted' &&
    ('submission' in outcome || 'review' in outcome)
  )
    deliver(ports, next, false);
  return {
    ...ownerReplySnapshot(ports, { artifact: next, snapshot }),
    ...outcome,
  };
}

type SimpleWrite = Extract<
  WriteRequest,
  { type: 'removeDraft' | 'setInstruction' | 'withdraw' | 'clean' }
>;

export function ownerWrite<K extends SimpleWrite['type']>(
  type: K,
  fixed?: WriteInput<K>,
) {
  return (
    ports: ApplicationPorts,
    artifact: Artifact,
    input: WriteInput<K>,
  ) => {
    const write = { ...input, ...fixed, type } as SimpleWrite;
    return ownerReplySnapshot(ports, commitArtifact(ports, artifact, write));
  };
}
