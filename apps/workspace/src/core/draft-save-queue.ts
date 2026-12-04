import { errorMessage } from '@humagent/contracts/values';

import { signal } from '#workspace/signal';

export type Save = (current: () => boolean) => Promise<boolean>;

export function draftSaveQueue() {
  const pending = signal(0);
  const failures = new Map<string, string>();
  const latest = new Map<string, number>();
  const discarded = new Map<string, number>();
  let tail = Promise.resolve();
  let sequence = 0;

  return {
    pending,
    failure: (key: string) => failures.get(key) ?? '',
    /** Whether a refused save keeps answers that are not stored. */
    failed: () => failures.size > 0,
    exclusive(key: string, run: (discard: () => void) => Promise<boolean>) {
      pending.set(pending() + 1);
      const result = tail.then(() =>
        run(() => {
          discarded.set(key, sequence);
          latest.delete(key);
          failures.delete(key);
        }),
      );
      tail = result.then(
        () => pending.set(pending() - 1),
        () => pending.set(pending() - 1),
      );
      return result;
    },
    enqueue(key: string, capture: () => Promise<Save | undefined>) {
      const attempt = ++sequence;
      pending.set(pending() + 1);
      // Capture answers while earlier saves are still in flight.
      const captured = Promise.resolve()
        .then(capture)
        .catch((cause: unknown): Save => async () => {
          throw cause;
        })
        .then((save) => {
          if (
            save &&
            attempt > Math.max(latest.get(key) ?? 0, discarded.get(key) ?? 0)
          )
            latest.set(key, attempt);
          return save;
        });
      const current = () => latest.get(key) === attempt;
      tail = tail.then(async () => {
        try {
          const save = await captured;
          if (save && current() && (await save(current))) failures.delete(key);
        } catch (cause) {
          failures.set(key, errorMessage(cause));
        } finally {
          if (current()) latest.delete(key);
          pending.set(pending() - 1);
        }
      });
      return tail;
    },
    async flush<T>(
      present: () => ReadonlySet<string>,
      run: (saved: boolean) => T,
    ) {
      while (pending()) await tail;
      return run(![...present()].some((key) => failures.has(key)));
    },
  };
}

export type DraftSaveQueue = ReturnType<typeof draftSaveQueue>;
