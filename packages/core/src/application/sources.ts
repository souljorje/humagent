import type { OpenedSession, WaitResult } from '@humagent/contracts/schemas';
import type { Source } from '@humagent/contracts/values';

import { createSession } from '#session';

import { type Actor, authorize } from './access';
import { complete, deliver } from './delivery';
import { ensure, OperationError } from './errors';
import { agentStatus } from './lifecycle';
import type { ApplicationPorts, SourceTarget, WaitSignal } from './ports';
import { interrupt, publishCurrent } from './sessions';

interface WaitInput {
  readonly source: string;
  readonly done?: string;
  readonly network?: boolean;
  readonly openOnly?: boolean;
}

export interface Wait {
  readonly opened?: OpenedSession & { readonly ended?: true };
  readonly result: Promise<WaitResult>;
}

function receiptSession(
  ports: ApplicationPorts,
  source: string,
  receipt: string,
) {
  return ports.sessions
    .values()
    .find(
      ({ source: saved, receipt: current, completedReceipts }) =>
        saved.value === source &&
        (current?.id === receipt || completedReceipts.includes(receipt)),
    );
}

function openSession(
  ports: ApplicationPorts,
  source: Source,
  recoverEnded: boolean,
) {
  const matches = Array.from(ports.sessions.values()).filter(
    ({ source: saved }) =>
      saved.kind === source.kind &&
      saved.value === source.value &&
      saved.network === source.network,
  );
  const existing =
    matches.find(({ ended }) => !ended) ??
    (recoverEnded
      ? matches.find(({ ended, feedback }) => ended && feedback.length)
      : undefined);
  if (existing) return existing;
  const session = createSession({
    id: ports.newId(),
    title: ports.sourceTitle(source),
    source,
    sessionKey: ports.newSessionKey(),
    createdAt: ports.now(),
  });
  ports.persist(session.id, session);
  return session;
}

async function openSource(
  ports: ApplicationPorts,
  actor: Actor,
  input: WaitInput,
  signal: WaitSignal,
  target: SourceTarget,
) {
  authorize('openSource', actor);
  const { done, network } = input;
  const { value } = target;
  // A receipt remains completable after its source is deleted.
  const recorded =
    done && target.kind === 'file'
      ? receiptSession(ports, value, done)
      : undefined;
  if (recorded?.ended) return recorded;
  const canonical =
    target.kind === 'url'
      ? { kind: 'url' as const, value, network: true }
      : await ports.resolveFile(value, network).catch((error) => {
          if (
            recorded &&
            error instanceof OperationError &&
            error.code === 'NOT_FOUND'
          )
            return recorded.source;
          throw error;
        });
  ensure(
    !ports.closing() && !signal.aborted,
    'INTERRUPTED',
    'Wait was interrupted',
  );
  if (done) {
    const matching = recorded ?? receiptSession(ports, canonical.value, done);
    ensure(
      matching,
      'STALE_RECEIPT',
      'Receipt is unknown or superseded for this source',
    );
    return matching;
  }
  return openSession(ports, canonical, !input.openOnly);
}

function resultOf(result: WaitResult): Wait {
  return { result: Promise.resolve(result) };
}

function available(ports: ApplicationPorts, id: string, signal: WaitSignal) {
  if (ports.closing() || signal.aborted) return false;
  ensure(
    !ports.presence(id).waiting,
    'LISTENER_ACTIVE',
    'Another agent is already waiting',
  );
  return true;
}

export async function wait(
  ports: ApplicationPorts,
  actor: Actor,
  input: WaitInput,
  signal: WaitSignal,
): Promise<Wait> {
  authorize('wait', actor);
  const target = ports.identifySource(input.source);
  const { id } = await openSource(ports, actor, input, signal, target);
  if (!available(ports, id, signal))
    return resultOf({ status: 'interrupted', session: id });

  const session = ports.sessions.get(id);
  const recoverEnded = session?.ended && !input.done;
  const openedPage =
    session && (!session.ended || recoverEnded)
      ? await ports.openPage(session, target)
      : undefined;
  if (openedPage && !available(ports, id, signal))
    return resultOf({ status: 'interrupted', session: id });

  const current = input.done
    ? complete(ports, actor, id, input.done)
    : ports.sessions.get(id);
  if (!current || !openedPage || (current.ended && !recoverEnded))
    return resultOf({ status: 'ended', session: id });

  const opened = openedPage.opened(
    target.kind === 'url' ? target.entry : undefined,
  );
  const early = {
    ...opened,
    ...(current.ended ? { ended: true as const } : {}),
  };
  if (input.openOnly)
    return {
      opened: early,
      result: Promise.resolve({
        ...(input.done ? agentStatus(ports, current) : {}),
        ...opened,
      }),
    };

  const waiter = ports.reserve(id, signal, (active) =>
    interrupt(ports, id, active),
  );
  if (!signal.aborted) publishCurrent(ports, id);
  if (current.feedback.length) deliver(ports, current);
  return { opened: early, result: waiter.result };
}
