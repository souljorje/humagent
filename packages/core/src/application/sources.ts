import type {
  AttemptConflict,
  OpenedArtifact,
  WaitResult,
} from '@humagent/contracts/schemas';
import type { Source } from '@humagent/contracts/values';

import {
  type Artifact,
  createArtifact,
  hasItems,
  nextAttemptId,
  pendingItems,
} from '#artifact';
import { hasUnfinishedReceipts } from '#artifact/views';

import { type Actor, authorize } from './access';
import { change, getArtifact, persistChange, publish } from './artifacts';
import { agentStatus, completeReceipt, deliver } from './delivery';
import { ensure, OperationError } from './errors';
import type {
  ApplicationPorts,
  Sources,
  SourceTarget,
  Waiter,
  WaitSignal,
} from './ports';

interface SourceInput {
  readonly source: string;
  readonly network?: boolean;
}

interface WaitInput extends SourceInput {
  readonly done?: string;
  readonly openOnly?: boolean;
  readonly attempt?: string;
}

export interface Wait {
  readonly opened?: OpenedArtifact & { readonly ended?: true };
  readonly result: Promise<WaitResult>;
}

function resolveSource(
  sources: Sources,
  target: SourceTarget,
  network?: boolean,
): Promise<Source> {
  return target.kind === 'url'
    ? Promise.resolve({
        kind: 'url',
        value: target.value,
        network: true,
        host: target.host,
      })
    : sources.resolveFile(target.value, network);
}

function findBound(
  ports: ApplicationPorts,
  source: Pick<Source, 'kind' | 'value'>,
) {
  return ports.storage
    .scan()
    .artifacts.find(
      ({ source: saved }) =>
        saved.kind === source.kind && saved.value === source.value,
    );
}

function active(ports: ApplicationPorts, signal: WaitSignal) {
  return !ports.runtime.closing() && !signal.aborted;
}

function createBoundArtifact(
  ports: ApplicationPorts,
  source: Source,
  input: WaitInput,
) {
  checkExplicitAttempt(undefined, input.attempt);
  ensure(!input.done, 'STALE_RECEIPT', 'Receipt is unknown for this source');
  const artifact = createArtifact({
    id: ports.ids.next(),
    title: ports.sources.title(source),
    source,
    sessionKey: ports.ids.credential(),
    createdAt: ports.now(),
  });
  ports.storage.save(artifact);
  return artifact;
}

export async function rebind(
  ports: ApplicationPorts,
  actor: Actor,
  input: SourceInput & { readonly artifact: string },
) {
  authorize('rebind', actor);
  const source = await resolveSource(
    ports.sources,
    ports.sources.identify(input.source),
    input.network,
  );
  const artifact = getArtifact(ports, input.artifact);
  const bound = findBound(ports, source);
  ensure(
    !bound || artifact.id === bound.id,
    'INVALID_INPUT',
    'Source already belongs to another artifact',
  );
  const result = persistChange(ports, artifact, {
    type: 'rebind',
    source,
    title: ports.sources.title(source),
    sessionKey: ports.ids.credential(),
  });
  ports.notifications.retire(artifact.id);
  return agentStatus(ports, result.artifact!);
}

function checkExplicitAttempt(current: string | undefined, attempt?: string) {
  ensure(
    attempt === undefined || attempt === current,
    'STALE_ATTEMPT',
    'Processing attempt is no longer active',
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
    ...ports.waiters.conflictCommands(artifact.id, current, replacement),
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
    'INTERRUPTED',
    'The source changed. Repeat the wait.',
  );
  if (latest.ended && latest.version !== before.version) return;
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
  const opened = page.opened(target?.kind === 'url' ? target.entry : undefined);
  change(ports, current, { type: 'open' });
  return { opened, result: Promise.resolve(opened) };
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
  if (
    artifact.ended &&
    !artifact.submissions.some((submission) =>
      hasItems(pendingItems(submission)),
    )
  )
    return resultOf({ status: 'ended', artifact: id });
  const activeAttempt = attempt ?? nextAttemptId(artifact, ports.ids.next());
  const { artifact: current } = change(ports, artifact, {
    type: 'claim',
    attempt: activeAttempt,
  });
  const waiter = ports.waiters.reserve(id, signal, (waiting) =>
    interrupt(ports, id, waiting),
  );
  publish(ports, current!);
  deliver(ports, current!, true);
  return {
    opened: opened && { ...opened, attempt: activeAttempt },
    result: waiter.result,
  };
}

async function listen(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: Pick<WaitInput, 'attempt' | 'done'>,
  signal: WaitSignal,
  target?: SourceTarget,
): Promise<Wait> {
  const attempt =
    input.attempt ?? (input.done ? artifact.attempt?.id : undefined);
  const shouldOpen = !artifact.ended || (!input.done && !!target);
  if (!input.done || !shouldOpen) checkWait(ports, artifact, attempt);
  if (!shouldOpen) return startListening(ports, artifact, attempt, signal);

  const page = await ports.sources.open(artifact);
  const latest = afterOpen(ports, artifact, signal);
  if (!latest)
    return resultOf({ status: 'interrupted', artifact: artifact.id });
  checkWait(ports, latest, attempt);
  const opened = page.opened(target?.kind === 'url' ? target.entry : undefined);
  const current = latest.ended
    ? change(ports, latest, { type: 'open' }).artifact!
    : latest;
  return startListening(ports, current, attempt, signal, opened);
}

function waitForArtifact(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: WaitInput,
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
  actor: Actor,
  input: WaitInput,
  signal: WaitSignal,
): Promise<Wait> {
  authorize('wait', actor);
  if (/^[\w-]{1,200}$/.test(input.source))
    return waitForArtifact(
      ports,
      getArtifact(ports, input.source),
      input,
      signal,
    );

  const target = ports.sources.identify(input.source);
  let artifact = findBound(ports, target);
  if (!artifact) {
    const source = await resolveSource(ports.sources, target, input.network);
    ensure(active(ports, signal), 'INTERRUPTED', 'Wait was interrupted');
    artifact =
      findBound(ports, source) ?? createBoundArtifact(ports, source, input);
  }
  return waitForArtifact(ports, artifact, input, signal, target);
}
