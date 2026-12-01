import { signal } from '@/client/signal';
import { errorMessage } from '@/shared/errors';

export type Save = (current: () => boolean) => Promise<boolean>;

export function submissions() {
  const pending = signal(0);
  const failures = new Map<string, string>();
  const latest = new Map<string, number>();
  let tail = Promise.resolve();
  let sequence = 0;

  return {
    pending,
    failure: (key: string) => failures.get(key) ?? '',
    submit(key: string, capture: () => Promise<Save | undefined>) {
      const attempt = ++sequence;
      pending.set(pending() + 1);
      // Capture answers while earlier saves are still in flight.
      const captured = Promise.resolve()
        .then(capture)
        .catch((cause: unknown): Save => async () => {
          throw cause;
        })
        .then((save) => {
          if (save && attempt > (latest.get(key) ?? 0))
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

export type Submissions = ReturnType<typeof submissions>;
