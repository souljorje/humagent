import type { OpenedSession, WaitResult } from '@humagent/contracts/schemas';
import type { Source } from '@humagent/contracts/values';

import {
  type Artifact,
  createArtifact,
  hasItems,
  pendingItems,
} from '#session';

import { type Actor, authorize } from './access';
import { agentStatus, complete, deliver } from './delivery';
import { ensure } from './errors';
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
  readonly opened?: OpenedSession & { readonly ended?: true };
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
  resolved = true,
) {
  const { artifacts, errors } = ports.storage.scan();
  const bound = artifacts.find(
    ({ source: saved }) =>
      saved.kind === source.kind && saved.value === source.value,
  );
  const unreadable = errors[0];
  ensure(
    !resolved || bound || !unreadable,
    'CORRUPT_ARTIFACT',
    `Cannot verify the source binding. ${unreadable?.message ?? ''}`,
  );
  return bound;
}

function active(ports: Pick<ApplicationPorts, 'runtime'>, signal: WaitSignal) {
  return !ports.runtime.closing() && !signal.aborted;
}

async function openArtifact(
  ports: ApplicationPorts,
  input: WaitInput,
  signal: WaitSignal,
) {
  const byId = /^[\w-]+$/.test(input.source)
    ? ports.storage.load(input.source)
    : undefined;
  if (byId) return { artifact: byId };
  const target = ports.sources.identify(input.source);
  const existing = findBound(ports, target, false);
  if (existing) return { artifact: existing, target };
  const source = await resolveSource(ports.sources, target, input.network);
  ensure(active(ports, signal), 'INTERRUPTED', 'Wait was interrupted');
  const recorded = findBound(ports, source);
  if (recorded) return { artifact: recorded, target };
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
  input: SourceInput & { readonly session: string },
) {
  authorize('rebind', actor);
  const source = await resolveSource(
    ports.sources,
    ports.sources.identify(input.source),
    input.network,
  );
  const artifact = getArtifact(ports, input.session);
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

function checkAttempt(
  ports: Pick<ApplicationPorts, 'waiters' | 'ids'>,
  artifact: Artifact,
  proposed: string,
) {
  const current = artifact.attempt?.id;
  ensure(
    !artifact.retiredAttempts.includes(proposed),
    'STALE_ATTEMPT',
    'Processing attempt is no longer active',
  );
  if (!current) return;
  ensure(
    proposed === current,
    'ATTEMPT_CONFLICT',
    ports.waiters.conflict(artifact.id, current, proposed),
  );
  if (ports.waiters.current(artifact.id)) {
    const replacement = ports.ids.next();
    ensure(
      false,
      'LISTENER_ACTIVE',
      ports.waiters.conflict(artifact.id, current, replacement),
    );
  }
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
    return resultOf({ status: 'interrupted', session: id });
  let current = getArtifact(ports, id);
  const proposed =
    input.attempt ??
    (input.done ? current.attempt?.id : undefined) ??
    ports.ids.next();
  if (!input.openOnly && !input.done) checkAttempt(ports, current, proposed);

  // Receipt reports and ended-artifact processing require no live source.
  if (input.done)
    current = complete(ports, actor, id, input.done, input.attempt);
  if (input.done && input.openOnly)
    return resultOf({ status: 'completed', session: id });
  // Opening a page can reopen an ended artifact. Processing by ID can
  // still drain an ended artifact without the source.
  const reopen = !input.done && (input.openOnly || !!target);
  const page =
    !current.ended || reopen ? await ports.sources.open(current) : undefined;
  if (!active(ports, signal))
    return resultOf({ status: 'interrupted', session: id });
  const latest = getArtifact(ports, id);
  ensure(
    current.sessionKey === latest.sessionKey,
    'INTERRUPTED',
    'The source changed. Repeat the wait.',
  );
  if (page && latest.ended && latest.version !== current.version)
    return resultOf({ status: 'interrupted', session: id });
  current = latest;
  if (!input.openOnly) checkAttempt(ports, current, proposed);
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
    return resultOf({ status: 'ended', session: id });
  current = change(ports, current, {
    type: 'claim',
    attempt: proposed,
  }).artifact!;
  const waiter = ports.waiters.reserve(id, signal, (waiting) =>
    interrupt(ports, id, waiting),
  );
  publishCurrent(ports, id);
  deliver(ports, current, true);
  return {
    opened: opened && { ...opened, attempt: proposed },
    result: waiter.result,
  };
}
