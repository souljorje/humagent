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
} from '#session';
import { hasUnfinishedReceipts } from '#session/views';

import { type Actor, authorize } from './access';
import { agentStatus, complete, deliver } from './delivery';
import { ensure, OperationError } from './errors';
import type {
  ApplicationPorts,
  Sources,
  SourceTarget,
  WaitSignal,
} from './ports';
import { change, getArtifact, interrupt, publishCurrent } from './sessions';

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
  ports: Pick<ApplicationPorts, 'storage'>,
  source: Pick<Source, 'kind' | 'value'>,
) {
  return ports.storage
    .scan()
    .artifacts.find(
      ({ source: saved }) =>
        saved.kind === source.kind && saved.value === source.value,
    );
}

function active(ports: Pick<ApplicationPorts, 'runtime'>, signal: WaitSignal) {
  return !ports.runtime.closing() && !signal.aborted;
}

async function openArtifact(
  ports: ApplicationPorts,
  input: WaitInput,
  signal: WaitSignal,
) {
  if (/^[\w-]{1,200}$/.test(input.source)) {
    const artifact = getArtifact(ports, input.source);
    checkExplicitAttempt(artifact.attempt?.id, input.attempt);
    return { artifact };
  }
  const target = ports.sources.identify(input.source);
  const existing = findBound(ports, target);
  if (existing) return { artifact: existing, target };
  const source = await resolveSource(ports.sources, target, input.network);
  ensure(active(ports, signal), 'INTERRUPTED', 'Wait was interrupted');
  const recorded = findBound(ports, source);
  if (recorded) return { artifact: recorded, target };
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
  return { artifact, target };
}

export async function rebind(
  ports: Omit<ApplicationPorts, 'runtime'>,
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
  const result = change(ports, artifact, {
    type: 'rebind',
    source,
    title: ports.sources.title(source),
    sessionKey: ports.ids.credential(),
  });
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
  ports: Pick<ApplicationPorts, 'waiters' | 'ids'>,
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

export async function wait(
  ports: ApplicationPorts,
  actor: Actor,
  input: WaitInput,
  signal: WaitSignal,
): Promise<Wait> {
  authorize('wait', actor);
  const { artifact, target } = await openArtifact(ports, input, signal);
  const { id } = artifact;
  if (!active(ports, signal))
    return resultOf({ status: 'interrupted', artifact: id });
  let current = getArtifact(ports, id);
  const attempt =
    input.attempt ?? (input.done ? current.attempt?.id : undefined);
  if (input.openOnly || input.done)
    checkExplicitAttempt(current.attempt?.id, input.attempt);
  else checkWait(ports, current, attempt);

  // Receipt reports and ended-artifact processing require no live source.
  if (input.done)
    current = complete(ports, actor, id, input.done, input.attempt);
  if (input.done && input.openOnly)
    return resultOf({ status: 'completed', artifact: id });
  // Opening a page can reopen an ended artifact. Processing by ID can
  // still drain an ended artifact without the source.
  const reopen = !input.done && (input.openOnly || !!target);
  const page =
    !current.ended || reopen ? await ports.sources.open(current) : undefined;
  if (!active(ports, signal))
    return resultOf({ status: 'interrupted', artifact: id });
  const latest = getArtifact(ports, id);
  ensure(
    current.sessionKey === latest.sessionKey,
    'INTERRUPTED',
    'The source changed. Repeat the wait.',
  );
  if (page && latest.ended && latest.version !== current.version)
    return resultOf({ status: 'interrupted', artifact: id });
  current = latest;
  if (input.openOnly) checkExplicitAttempt(current.attempt?.id, attempt);
  else checkWait(ports, current, attempt);
  const opened = page?.opened(
    target?.kind === 'url' ? target.entry : undefined,
  );
  if (opened && (input.openOnly || current.ended))
    current = change(ports, current, { type: 'open' }).artifact!;
  if (input.openOnly) return { opened, result: Promise.resolve(opened!) };

  if (
    current.ended &&
    !current.submissions.some((submission) =>
      hasItems(pendingItems(submission)),
    )
  )
    return resultOf({ status: 'ended', artifact: id });
  const activeAttempt = attempt ?? nextAttemptId(current, ports.ids.next());
  current = change(ports, current, {
    type: 'claim',
    attempt: activeAttempt,
  }).artifact!;
  const waiter = ports.waiters.reserve(id, signal, (waiting) =>
    interrupt(ports, id, waiting),
  );
  publishCurrent(ports, id);
  deliver(ports, current, true);
  return {
    opened: opened && { ...opened, attempt: activeAttempt },
    result: waiter.result,
  };
}
