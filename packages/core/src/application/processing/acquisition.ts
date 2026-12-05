import type {
  AgentClaimConflict,
  OpenedArtifact,
  WaitResult,
} from '@humagent/contracts/agent';
import type { AgentInput } from '@humagent/contracts/capabilities';
import { isIdentifier } from '@humagent/shared';

import { requireArtifact } from '#application/artifacts/queries';
import { createBoundArtifact } from '#application/artifacts/source-binding';
import {
  commitArtifact,
  notifyWatchers,
  persistArtifactTransition,
  type WriteInput,
} from '#application/commit';
import type {
  ApplicationPorts,
  Listener,
  SourceTarget,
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

function isWaitActive(ports: ApplicationPorts, signal: WaitSignal) {
  return !ports.runtime.closing() && !signal.aborted;
}

export function deliver(
  ports: ApplicationPorts,
  artifact: Artifact,
  resume: boolean,
) {
  const { id } = artifact;
  const listener = ports.listeners.current(id);
  if (!listener) return;
  try {
    const result = persistArtifactTransition(ports, artifact, {
      type: 'acquire',
      resume,
    });
    if (result.status === 'delivery') {
      listener.resolve({ ...result.delivery, artifact: id });
      notifyWatchers(ports, result.artifact);
    }
  } catch (error) {
    if (listener.reject(error)) notifyWatchers(ports, artifact);
  }
}

function completeReceipt(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: Omit<WriteInput<'complete'>, 'retentionMs'>,
) {
  return commitArtifact(ports, artifact, {
    ...input,
    type: 'complete',
    retentionMs: ports.completedRetentionMs,
  }).artifact;
}

function ensureCurrentClaim(current: string | undefined, claim?: string) {
  ensure(
    claim === undefined || claim === current,
    INACTIVE_CLAIM,
    'STALE_CLAIM',
  );
}

function ensureWaitAllowed(
  ports: ApplicationPorts,
  artifact: Artifact,
  claim?: string,
) {
  const current = artifact.claim?.id;
  ensureCurrentClaim(current, claim);
  if (!current) return;
  const listening = !!ports.listeners.current(artifact.id);
  if (claim && !listening) return;
  const replacement = nextAgentClaimId(artifact, ports.ids.next());
  const data: AgentClaimConflict = {
    artifact: artifact.id,
    claim: current,
    unfinishedReceipts: hasUnfinishedReceipts(artifact),
    listening,
    replacement,
  };
  throw new OperationError(
    claim ? 'LISTENER_ACTIVE' : 'CLAIM_CONFLICT',
    `Agent claim ${current} owns artifact ${artifact.id}. ` +
      `Unfinished receipts: ${data.unfinishedReceipts}. Listening: ${listening}.`,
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
  if (!isWaitActive(ports, signal)) return;
  const latest = requireArtifact(ports, before.id);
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
  ensureCurrentClaim(artifact.claim?.id, claim);
  const page = await ports.pages.open(artifact);
  const current = afterOpen(ports, artifact, signal);
  if (!current)
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  ensureCurrentClaim(current.claim?.id, claim);
  const opened = page.opened(target?.entry);
  return { opened, result: Promise.resolve({ ...opened, status: 'opened' }) };
}

function interrupt(ports: ApplicationPorts, id: string, listener: Listener) {
  if (!listener.resolve({ status: 'interrupted', artifact: id })) return;
  const artifact = ports.storage.load(id);
  if (artifact) notifyWatchers(ports, artifact);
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
  const { artifact: current } = persistArtifactTransition(ports, artifact, {
    type: 'claim',
    claim: activeClaim,
  });
  const listener = ports.listeners.reserve(id, signal, (active) =>
    interrupt(ports, id, active),
  );
  // Publish the saved claim with its listener before acquisition can resolve it.
  notifyWatchers(ports, current);
  deliver(ports, current, true);
  return {
    opened: opened && { ...opened, claim: activeClaim },
    result: listener.result,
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
  if (!input.done) ensureWaitAllowed(ports, artifact, claim);

  const page = await ports.pages.open(artifact);
  const latest = afterOpen(ports, artifact, signal);
  if (!latest)
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  ensureWaitAllowed(ports, latest, claim);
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
  if (!isWaitActive(ports, signal)) {
    if (!target) ensureCurrentClaim(artifact.claim?.id, input.claim);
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
  if (isIdentifier(input.source))
    return waitForArtifact(
      ports,
      requireArtifact(ports, input.source),
      input,
      signal,
    );

  const target = ports.sources.resolve(input.source, input.network);
  let artifact = ports.storage.readArtifactBySource(target.identity);
  if (!artifact) {
    const binding = await target.bind();
    ensure(isWaitActive(ports, signal), 'Wait was interrupted', 'INTERRUPTED');
    artifact = ports.storage.readArtifactBySource(binding.source);
    if (!artifact) {
      ensureCurrentClaim(undefined, input.claim);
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
