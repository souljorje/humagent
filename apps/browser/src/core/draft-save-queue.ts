import { errorMessage } from '@humagent/shared';

import { signal } from '#browser/signal';

import { staleDraft } from './session';

export type Save = (current: () => boolean) => Promise<void>;

type SaveKey = string | symbol;

/** Pending saves share a base that advances when a local save succeeds. */
export interface SaveBase<T> {
  value: T;
}

interface QueueState {
  readonly pending: ReturnType<typeof signal<number>>;
  drained?: PromiseWithResolvers<void>;
}

function begin(state: QueueState) {
  if (!state.pending()) state.drained = Promise.withResolvers();
  state.pending.set(state.pending() + 1);
}

function finish(state: QueueState) {
  state.pending.set(state.pending() - 1);
  if (state.pending()) return;
  state.drained?.resolve();
  state.drained = undefined;
}

export function draftSaveQueue() {
  const pending = signal(0);
  const state: QueueState = { pending };
  const failures = new Map<SaveKey, string>();
  const latest = new Map<SaveKey, number>();
  const discarded = new Map<SaveKey, number>();
  let tail = Promise.resolve();
  let sequence = 0;

  return {
    pending,
    failure: (key: SaveKey) => failures.get(key) ?? '',
    /** Whether a refused save keeps answers that are not stored. */
    failed: () => failures.size > 0,
    exclusive(key: string, run: (discard: () => void) => Promise<void>) {
      begin(state);
      const result = tail.then(async () => {
        const discard = () => {
          discarded.set(key, sequence);
          latest.delete(key);
          failures.delete(key);
        };
        try {
          await run(discard);
        } catch (cause) {
          if (staleDraft(cause)) {
            if (latest.has(key)) failures.set(key, errorMessage(cause));
            discarded.set(key, sequence);
            latest.delete(key);
          }
          throw cause;
        }
      });
      tail = result.then(
        () => finish(state),
        () => finish(state),
      );
      return result;
    },
    enqueue(
      key: SaveKey,
      capture: () => Save | undefined | Promise<Save | undefined>,
    ) {
      const attempt = ++sequence;
      begin(state);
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
          if (save && current()) {
            await save(current);
            if (current()) failures.delete(key);
          }
        } catch (cause) {
          failures.set(key, errorMessage(cause));
          if (staleDraft(cause)) {
            discarded.set(key, sequence);
            latest.delete(key);
          }
        } finally {
          if (current()) latest.delete(key);
          finish(state);
        }
      });
      return tail;
    },
    flush: () => state.drained?.promise,
  };
}

export type DraftSaveQueue = ReturnType<typeof draftSaveQueue>;
