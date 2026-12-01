import { signal } from '@/shared/signal';

function clearFailure(
  failures: Map<string, Set<number>>,
  key: string,
  attempt: number,
) {
  const attempts = failures.get(key);
  if (attempts?.delete(attempt) && !attempts.size) failures.delete(key);
}

export function submissions() {
  const pending = signal(0);
  const failures = new Map<string, Set<number>>();
  let tail = Promise.resolve();
  let sequence = 0;

  return {
    pending,
    submit(
      key: string,
      priorFailures: Map<string, number>,
      save: () => Promise<boolean>,
    ) {
      const attempt = ++sequence;
      pending.set(pending() + 1);
      const job = tail.then(save);
      tail = job
        .then(
          (saved) => {
            if (!saved) return;
            failures.delete(key);
            // The same form may retry after its key changes.
            for (const [priorKey, prior] of priorFailures)
              clearFailure(failures, priorKey, prior);
            priorFailures.clear();
          },
          () => {
            const prior = priorFailures.get(key);
            if (prior !== undefined) clearFailure(failures, key, prior);
            const attempts = failures.get(key) ?? new Set();
            attempts.add(attempt);
            failures.set(key, attempts);
            priorFailures.set(key, attempt);
          },
        )
        .finally(() => pending.set(pending() - 1));
      return job.then(() => undefined);
    },
    async flush<T>(run: (saved: boolean) => T) {
      while (pending()) await tail;
      return run(failures.size === 0);
    },
  };
}

export type Submissions = ReturnType<typeof submissions>;
