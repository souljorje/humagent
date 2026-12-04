export const ALREADY_PROCESSED = 'already-processed';
export const OPERATION_EXPIRED = 'expired';
export const OPERATION_FUTURE_MS = 60_000;
const OPERATION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function operationTime(id: string) {
  return Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}

// Operation deadline rule: acceptance and pruning both include the final millisecond.
export function operationExpired(id: string, now: number) {
  return now > operationTime(id) + OPERATION_WINDOW_MS;
}
