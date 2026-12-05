export const LIMITS = {
  rpcBody: 256 * 1024,
  queryPage: 100,
  pending: 100,
  feedback: 2000,
  feedbackPerReceipt: 100,
  comment: 4000,
  instruction: 4000,
  text: 50000,
  key: 200,
} as const;

export const COMPLETED_RETENTION_SETTING =
  'HUMAGENT_COMPLETED_RETENTION_SECONDS';
export const DEFAULT_COMPLETED_RETENTION_SECONDS = 604800;

export const DEFAULT_QUERY_PAGE = 25;
