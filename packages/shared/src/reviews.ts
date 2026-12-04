import type { Json } from './json';

export const ITEM_LABELS = {
  queued: 'Queued',
  processing: 'Processing',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  withdrawn: 'Withdrawn',
} as const;

export const ITEM_STATES = Object.keys(
  ITEM_LABELS,
) as (keyof typeof ITEM_LABELS)[];
export const REPORT_STATES = ['completed', 'failed', 'blocked'] as const;
export const ACTIONS = ['human', 'external'] as const;
export const ALREADY_PROCESSED = 'already-processed';

export const FEEDBACK_MODES = ['collect', 'live'] as const;

/** What the owner sees of the agent. */
export const AGENT_STATES = ['idle', 'connected', 'sent', 'working'] as const;

export function ownerContext<V>({
  page,
  revision,
  title,
  viewport,
}: {
  readonly page: string;
  readonly revision: string;
  readonly title?: string;
  readonly viewport?: V;
}) {
  return {
    page,
    revision,
    ...(title === undefined ? {} : { title }),
    ...(viewport === undefined ? {} : { viewport }),
  };
}

export function hasValidChangeTargets({
  changes,
  targets,
}: {
  readonly changes: readonly { readonly target: number }[];
  readonly targets: readonly unknown[];
}) {
  return changes.every(
    ({ target }) =>
      Number.isInteger(target) && target >= 0 && target < targets.length,
  );
}

interface ChangeFields {
  readonly id: string;
  readonly type: string;
  readonly target: number;
  readonly oldValue?: Json;
}

export function continueChanges<T extends ChangeFields>(
  changes: readonly T[],
  previous: readonly ChangeFields[],
) {
  const byId = new Map(previous.map((change) => [change.id, change]));
  return changes.map((change) => {
    const before = byId.get(change.id);
    if (before?.type !== change.type || before.target !== change.target)
      return change;
    const { oldValue: _, ...after } = change;
    return before.oldValue === undefined
      ? after
      : { ...after, oldValue: before.oldValue };
  });
}

export function changeInput({
  id,
  type,
  target,
  value,
  oldValue,
}: ChangeFields & { readonly value: Json }) {
  return {
    id,
    type,
    target,
    value,
    ...(oldValue === undefined ? {} : { oldValue }),
  };
}

export function isSamePageReply(
  earlier: { readonly context: { readonly page: string } } | undefined,
  page: string,
) {
  return earlier?.context.page === page;
}
