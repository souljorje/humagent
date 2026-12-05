export const REVIEW_LABELS = {
  queued: 'Queued',
  processing: 'Processing',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  withdrawn: 'Withdrawn',
} as const;

export const REVIEW_STATES = Object.keys(
  REVIEW_LABELS,
) as (keyof typeof REVIEW_LABELS)[];
export const FINAL_STATES = ['completed', 'failed', 'withdrawn'] as const;
const finalStates: ReadonlySet<keyof typeof REVIEW_LABELS> = new Set(
  FINAL_STATES,
);
export const isFinalState = (state: keyof typeof REVIEW_LABELS) =>
  finalStates.has(state);

export const REPORT_STATES = ['completed', 'failed', 'blocked'] as const;
export const ACTIONS = ['human', 'external'] as const;

export const FEEDBACK_MODES = ['collect', 'live'] as const;

/** What the owner sees of the agent. */
export const AGENT_STATES = ['idle', 'listening', 'queued', 'working'] as const;
