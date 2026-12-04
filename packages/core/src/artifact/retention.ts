import type { StoredItem } from '@humagent/contracts/stored';

import { expired } from './items';
import type { Artifact } from './types';

function pruneItems(artifact: Artifact, remove: (item: StoredItem) => boolean) {
  const removed = artifact.items.filter(remove);
  if (!removed.length) return { artifact, removed: 0 };
  const ids = new Set(removed.map(({ id }) => id));
  const instructions = new Map<string, string>();
  for (const item of removed)
    if (item.kind === 'instruction' && item.state.kind !== 'withdrawn')
      instructions.set(item.submission, item.content.text);

  const submissions = artifact.submissions.flatMap((submission) => {
    const itemIds = submission.itemIds.filter((id) => !ids.has(id));
    if (!itemIds.length) return [];
    if (itemIds.length === submission.itemIds.length) return [submission];
    const instruction = instructions.get(submission.id);
    return [
      {
        ...submission,
        itemIds,
        ...(instruction === undefined ? {} : { instruction }),
      },
    ];
  });
  return {
    removed: removed.length,
    artifact: {
      ...artifact,
      items: artifact.items.filter(({ id }) => !ids.has(id)),
      submissions,
    },
  };
}

export function expire(artifact: Artifact, at: number) {
  return pruneItems(artifact, (item) => expired(item, at)).artifact;
}

export function clean(artifact: Artifact, completedOnly: boolean) {
  return pruneItems(
    artifact,
    ({ state }) =>
      state.kind === 'completed' ||
      (!completedOnly &&
        (state.kind === 'failed' || state.kind === 'withdrawn')),
  );
}
