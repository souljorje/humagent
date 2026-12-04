import type {
  AttemptConflict,
  OpenedArtifact,
  WaitResult,
} from '@humagent/contracts/agent';
import type { AgentInput } from '@humagent/contracts/capabilities';
import { isArtifactId } from '@humagent/shared';

import { getArtifact } from '#application/artifacts/queries';
import { createBoundArtifact } from '#application/artifacts/source-binding';
import {
  change,
  persistChange,
  publish,
  type WriteInput,
} from '#application/commit';
import type {
  ApplicationPorts,
  SourceTarget,
  Waiter,
  WaitSignal,
} from '#application/ports';
import { type Artifact, hasUnfinishedReceipts, nextAttemptId } from '#artifact';
import { ensure, INACTIVE_ATTEMPT, OperationError } from '#errors';

export interface Wait {
  readonly opened?: OpenedArtifact;
  readonly result: Promise<WaitResult>;
}

function active(ports: ApplicationPorts, signal: WaitSignal) {
  return !ports.runtime.closing() && !signal.aborted;
}

export function deliver(
  ports: ApplicationPorts,
  artifact: Artifact,
  resume: boolean,
) {
  const { id } = artifact;
  const waiter = ports.waiters.current(id);
  if (!waiter) return;
  try {
    const result = persistChange(ports, artifact, {
      type: 'take',
      resume,
    });
    if (result.status === 'delivery') {
      waiter.resolve({ ...result.delivery, artifact: id });
      publish(ports, result.artifact);
    }
  } catch (error) {
    if (waiter.reject(error)) publish(ports, artifact);
  }
}

function completeReceipt(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: Omit<WriteInput<'complete'>, 'retentionMs'>,
) {
  return change(ports, artifact, {
    ...input,
    type: 'complete',
    retentionMs: ports.completedRetentionMs,
  }).artifact;
}

function checkExplicitAttempt(current: string | undefined, attempt?: string) {
  ensure(
    attempt === undefined || attempt === current,
    INACTIVE_ATTEMPT,
    'STALE_ATTEMPT',
  );
}

function checkWait(
  ports: ApplicationPorts,
  artifact: Artifact,
  attempt?: string,
) {
  const current = artifact.attempt?.id;
  checkExplicitAttempt(current, attempt);
  if (!current) return;
  const waiting = !!ports.waiters.current(artifact.id);
  if (attempt && !waiting) return;
  const replacement = nextAttemptId(artifact, ports.ids.next());
  const data: AttemptConflict = {
    artifact: artifact.id,
    attempt: current,
    unfinishedReceipts: hasUnfinishedReceipts(artifact),
    waiting,
    replacement,
  };
  throw new OperationError(
    attempt ? 'LISTENER_ACTIVE' : 'ATTEMPT_CONFLICT',
    `Processing attempt ${current} owns artifact ${artifact.id}. ` +
      `Unfinished receipts: ${data.unfinishedReceipts}. Active wait: ${waiting}.`,
    data,
  );
}

function resultOf(result: WaitResult): Wait {
  return { result: Promise.resolve(result) };
}

function afterOpen(
  ports: ApplicationPorts,
  before: Artifact,
  signal: WaitSignal,
) {
  if (!active(ports, signal)) return;
  const latest = getArtifact(ports, before.id);
  ensure(
    before.sessionKey === latest.sessionKey,
    'The source changed. Repeat the wait.',
    'INTERRUPTED',
  );
  return latest;
}

async function openOnly(
  ports: ApplicationPorts,
  artifact: Artifact,
  attempt: string | undefined,
  signal: WaitSignal,
  target?: SourceTarget,
): Promise<Wait> {
  checkExplicitAttempt(artifact.attempt?.id, attempt);
  const page = await ports.sources.open(artifact);
  const current = afterOpen(ports, artifact, signal);
  if (!current)
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  checkExplicitAttempt(current.attempt?.id, attempt);
  const opened = page.opened(target?.entry);
  return { opened, result: Promise.resolve({ ...opened, status: 'opened' }) };
}

function interrupt(ports: ApplicationPorts, id: string, waiter: Waiter) {
  if (!waiter.resolve({ status: 'interrupted', artifact: id })) return;
  const artifact = ports.storage.load(id);
  if (artifact) publish(ports, artifact);
}

function startListening(
  ports: ApplicationPorts,
  artifact: Artifact,
  attempt: string | undefined,
  signal: WaitSignal,
  opened?: OpenedArtifact,
): Wait {
  const { id } = artifact;
  const activeAttempt = attempt ?? nextAttemptId(artifact, ports.ids.next());
  const { artifact: current } = change(ports, artifact, {
    type: 'claim',
    attempt: activeAttempt,
  });
  const waiter = ports.waiters.reserve(id, signal, (waiting) =>
    interrupt(ports, id, waiting),
  );
  publish(ports, current);
  deliver(ports, current, true);
  return {
    opened: opened && { ...opened, attempt: activeAttempt },
    result: waiter.result,
  };
}

async function listen(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: Pick<AgentInput<'wait'>, 'attempt' | 'done'>,
  signal: WaitSignal,
  target?: SourceTarget,
): Promise<Wait> {
  const attempt =
    input.attempt ?? (input.done ? artifact.attempt?.id : undefined);
  if (!input.done) checkWait(ports, artifact, attempt);

  const page = await ports.sources.open(artifact);
  const latest = afterOpen(ports, artifact, signal);
  if (!latest)
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  checkWait(ports, latest, attempt);
  const opened = page.opened(target?.entry);
  return startListening(ports, latest, attempt, signal, opened);
}

function waitForArtifact(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: AgentInput<'wait'>,
  signal: WaitSignal,
  target?: SourceTarget,
) {
  if (!active(ports, signal)) {
    if (!target) checkExplicitAttempt(artifact.attempt?.id, input.attempt);
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  }
  const current = input.done
    ? completeReceipt(ports, artifact, {
        receipt: input.done,
        attempt: input.attempt,
      })
    : artifact;
  if (!input.openOnly) return listen(ports, current, input, signal, target);
  if (input.done)
    return resultOf({ status: 'completed', artifact: current.id });
  return openOnly(ports, current, input.attempt, signal, target);
}

export async function wait(
  ports: ApplicationPorts,
  input: AgentInput<'wait'>,
  signal: WaitSignal,
): Promise<Wait> {
  if (isArtifactId(input.source))
    return waitForArtifact(
      ports,
      getArtifact(ports, input.source),
      input,
      signal,
    );

  const target = ports.sources.resolve(input.source, input.network);
  let artifact = ports.storage.findBySource(target.identity);
  if (!artifact) {
    const binding = await target.bind();
    ensure(active(ports, signal), 'Wait was interrupted', 'INTERRUPTED');
    artifact = ports.storage.findBySource(binding.source);
    if (!artifact) {
      checkExplicitAttempt(undefined, input.attempt);
      ensure(
        !input.done,
        'Receipt is unknown for this source',
        'STALE_RECEIPT',
      );
      artifact = createBoundArtifact(ports, binding);
    }
  }
  return waitForArtifact(ports, artifact, input, signal, target);
}
