import { ensure } from '#errors';

import { isWithdrawable, requireItem, updateItems } from './items';
import type { Artifact, WriteOf } from './types';

export function withdraw(
  artifact: Artifact,
  { item, at }: WriteOf<'withdraw'>,
) {
  const entry = requireItem(artifact, item, at);
  if (entry.lifecycle.state.kind === 'withdrawn') return artifact;
  ensure(
    isWithdrawable(entry.lifecycle),
    'Only an item that was never acquired can be withdrawn',
    'NOT_WITHDRAWABLE',
  );
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    state: { kind: 'withdrawn', at },
  }));
}
