import type {
  AgentClaimConflict,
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
import {
  type Artifact,
  hasUnfinishedReceipts,
  nextAgentClaimId,
} from '#artifact';
import { ensure, INACTIVE_CLAIM, OperationError } from '#errors';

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

function checkExplicitClaim(current: string | undefined, claim?: string) {
  ensure(
    claim === undefined || claim === current,
    INACTIVE_CLAIM,
    'STALE_CLAIM',
  );
}

function checkWait(
  ports: ApplicationPorts,
  artifact: Artifact,
  claim?: string,
) {
  const current = artifact.claim?.id;
  checkExplicitClaim(current, claim);
  if (!current) return;
  const waiting = !!ports.waiters.current(artifact.id);
  if (claim && !waiting) return;
  const replacement = nextAgentClaimId(artifact, ports.ids.next());
  const data: AgentClaimConflict = {
    artifact: artifact.id,
    claim: current,
    unfinishedReceipts: hasUnfinishedReceipts(artifact),
    waiting,
    replacement,
  };
  throw new OperationError(
    claim ? 'LISTENER_ACTIVE' : 'CLAIM_CONFLICT',
    `Agent claim ${current} owns artifact ${artifact.id}. ` +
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
  claim: string | undefined,
  signal: WaitSignal,
  target?: SourceTarget,
): Promise<Wait> {
  checkExplicitClaim(artifact.claim?.id, claim);
  const page = await ports.pages.open(artifact);
  const current = afterOpen(ports, artifact, signal);
  if (!current)
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  checkExplicitClaim(current.claim?.id, claim);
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
  claim: string | undefined,
  signal: WaitSignal,
  opened?: OpenedArtifact,
): Wait {
  const { id } = artifact;
  const activeClaim = claim ?? nextAgentClaimId(artifact, ports.ids.next());
  const { artifact: current } = change(ports, artifact, {
    type: 'claim',
    claim: activeClaim,
  });
  const waiter = ports.waiters.reserve(id, signal, (waiting) =>
    interrupt(ports, id, waiting),
  );
  publish(ports, current);
  deliver(ports, current, true);
  return {
    opened: opened && { ...opened, claim: activeClaim },
    result: waiter.result,
  };
}

async function listen(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: Pick<AgentInput<'wait'>, 'claim' | 'done'>,
  signal: WaitSignal,
  target?: SourceTarget,
): Promise<Wait> {
  const claim = input.claim ?? (input.done ? artifact.claim?.id : undefined);
  if (!input.done) checkWait(ports, artifact, claim);

  const page = await ports.pages.open(artifact);
  const latest = afterOpen(ports, artifact, signal);
  if (!latest)
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  checkWait(ports, latest, claim);
  const opened = page.opened(target?.entry);
  return startListening(ports, latest, claim, signal, opened);
}

function waitForArtifact(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: AgentInput<'wait'>,
  signal: WaitSignal,
  target?: SourceTarget,
) {
  if (!active(ports, signal)) {
    if (!target) checkExplicitClaim(artifact.claim?.id, input.claim);
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  }
  const current = input.done
    ? completeReceipt(ports, artifact, {
        receipt: input.done,
        claim: input.claim,
      })
    : artifact;
  if (!input.openOnly) return listen(ports, current, input, signal, target);
  if (input.done)
    return resultOf({ status: 'completed', artifact: current.id });
  return openOnly(ports, current, input.claim, signal, target);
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
      checkExplicitClaim(undefined, input.claim);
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
