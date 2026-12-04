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

export const FEEDBACK_MODES = ['collect', 'live'] as const;

/** What the owner sees of the agent. */
export const AGENT_STATES = ['idle', 'connected', 'sent', 'working'] as const;
