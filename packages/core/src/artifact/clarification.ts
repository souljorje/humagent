import type { Clarification } from '@humagent/contracts/primitives';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { requireItem, updateItems } from './items';
import type { Artifact, WriteOf } from './types';
import { text } from './validate';

export function reply(artifact: Artifact, write: WriteOf<'reply'>) {
  const { item, block, at } = write;
  const entry = requireItem(artifact, item, at);
  const { state: current } = entry.lifecycle;
  ensure(
    current.kind === 'blocked' &&
      current.humanRequired &&
      current.block === block,
    'Reply must identify the outstanding human action',
    'STALE_ACTION',
  );
  const clarification: Clarification = {
    kind: 'clarification',
    block,
    at,
    text: text(write.text, 'Clarification', LIMITS.comment),
  };
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    state: { kind: 'queued' },
    conversation: [...lifecycle.conversation, clarification],
  }));
}
