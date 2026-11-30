import { signal, type Signal } from '@/shared/signal';

type Source = string | object;

interface Queue {
  readonly pending: Signal<number>;
  readonly latest: Map<Source, symbol>;
  readonly failures: Set<Source>;
  tail: Promise<void>;
}

function finish(
  queue: Queue,
  source: Source,
  attempt: symbol,
  saved: boolean | undefined,
) {
  if (queue.latest.get(source) === attempt) queue.latest.delete(source);
  if (saved === false) queue.failures.add(source);
  else if (saved) queue.failures.delete(source);
  queue.pending.set(queue.pending() - 1);
}

export function submissions() {
  const queue: Queue = {
    pending: signal(0),
    latest: new Map(),
    failures: new Set(),
    tail: Promise.resolve(),
  };

  return {
    pending: queue.pending,
    submit(source: Source, save: () => Promise<true | undefined>) {
      const attempt = Symbol();
      queue.latest.set(source, attempt);
      queue.pending.set(queue.pending() + 1);
      const job = queue.tail.then(() => {
        if (queue.latest.get(source) === attempt) return save();
      });
      queue.tail = job.then(
        (saved) => finish(queue, source, attempt, saved),
        () => finish(queue, source, attempt, false),
      );
      return job.then(() => undefined);
    },
    async flush<T>(run: (saved: boolean) => T) {
      while (queue.pending()) await queue.tail;
      return run(queue.failures.size === 0);
    },
  };
}

export type Submissions = ReturnType<typeof submissions>;
