import { ensure } from '@humagent/core/errors';
import {
  COMPLETED_RETENTION_SETTING,
  DEFAULT_COMPLETED_RETENTION_SECONDS,
} from '@humagent/shared';

export function completedRetentionMs() {
  const raw = process.env[COMPLETED_RETENTION_SETTING];
  if (raw === undefined) return DEFAULT_COMPLETED_RETENTION_SECONDS * 1000;
  const duration = Number(raw) * 1000;
  ensure(
    /^\d+$/.test(raw) &&
      duration > 0 &&
      Number.isSafeInteger(duration) &&
      Number.isSafeInteger(Date.now() + duration),
    `${COMPLETED_RETENTION_SETTING} must be a positive whole number of seconds with a representable deadline.`,
  );
  return duration;
}
