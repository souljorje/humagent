import type { LiveSnapshot, OwnerSnapshot } from '@humagent/contracts/values';

import {
  apply,
  type Artifact,
  isIdleExpired,
  ownerView,
  type Write,
} from '#session';
import { agentState } from '#session/views';

import { type Actor, authorize, type Owner } from './access';
import { ensure, OperationError } from './errors';
import type { ApplicationPorts, ArtifactStorage, Waiter } from './ports';

export function getArtifact(
  { storage }: { readonly storage: Pick<ArtifactStorage, 'load'> },
  id: string,
) {
  const artifact = storage.load(id);
  ensure(artifact, 'NOT_FOUND', 'Artifact not found');
  return artifact;
}

export function ownerArtifact(
  ports: Pick<ApplicationPorts, 'storage'>,
  actor: Owner,
) {
  const artifact = getArtifact(ports, actor.session);
  ensure(
    artifact.sessionKey === actor.key,
    'FORBIDDEN',
    'This source binding has changed',
  );
  return artifact;
}

export function ownerSnapshot(artifact: Artifact): OwnerSnapshot {
  return { version: artifact.version, artifact: ownerView(artifact) };
}

export function view(ports: Pick<ApplicationPorts, 'storage'>, actor: Actor) {
  authorize('view', actor);
  return ownerSnapshot(ownerArtifact(ports, actor));
}

function liveSnapshot(
  ports: Pick<ApplicationPorts, 'waiters'>,
  artifact: Artifact,
): LiveSnapshot {
  return {
    ...ownerSnapshot(artifact),
    agent: agentState(artifact, !!ports.waiters.current(artifact.id)),
  };
}

export function liveView(
  ports: Pick<ApplicationPorts, 'storage' | 'waiters'>,
  actor: Actor,
) {
  authorize('liveView', actor);
  const artifact = ports.storage.load(actor.session);
  if (artifact?.sessionKey === actor.key) return liveSnapshot(ports, artifact);
}

export function publish(
  ports: Pick<ApplicationPorts, 'notifications' | 'waiters'>,
  artifact: Artifact,
) {
  ports.notifications.publish(artifact.id, liveSnapshot(ports, artifact));
}

export function publishCurrent(
  ports: Pick<ApplicationPorts, 'storage' | 'notifications' | 'waiters'>,
  id: string,
) {
  const artifact = ports.storage.load(id);
  if (artifact) publish(ports, artifact);
}

export function interrupt(
  ports: Pick<ApplicationPorts, 'storage' | 'notifications' | 'waiters'>,
  id: string,
  waiter: Waiter,
) {
  if (waiter.resolve({ status: 'interrupted', artifact: id }))
    publishCurrent(ports, id);
}

export function sweepIdle(
  ports: Pick<
    ApplicationPorts,
    'storage' | 'notifications' | 'waiters' | 'now'
  >,
) {
  const at = ports.now();
  for (const artifact of ports.storage.scan().artifacts) {
    const { id } = artifact;
    if (
      !isIdleExpired(artifact, at) ||
      ports.waiters.current(id) ||
      ports.notifications.viewing(id)
    )
      continue;
    ports.storage.remove(id);
    ports.notifications.retire(id);
  }
}

export type WriteInput<T extends Write['type']> = Omit<
  Extract<Write, { type: T }>,
  'type' | 'at'
>;
type WithoutTime<T = Write> = T extends Write ? Omit<T, 'at'> : never;
type ChangePorts = Pick<
  ApplicationPorts,
  'storage' | 'notifications' | 'waiters' | 'now'
>;

export function change(
  ports: ChangePorts,
  artifact: Artifact,
  input: WithoutTime,
) {
  const result = apply(artifact, { ...input, at: ports.now() });
  if (!result.ok) throw new OperationError(result.code, result.message);
  const next = result.artifact;
  const { id } = artifact;
  if (!next) {
    ports.storage.remove(id);
    ports.notifications.retire(id);
  } else if (next !== artifact) {
    ports.storage.save(next);
    if (input.type === 'rebind') ports.notifications.retire(id);
    if (input.type === 'end')
      ports.waiters.current(id)?.resolve({ status: 'ended', artifact: id });
    if (input.type === 'release')
      ports.waiters
        .current(id)
        ?.resolve({ status: 'interrupted', artifact: id });
    if (input.type !== 'rebind' && input.type !== 'take') publish(ports, next);
  }
  return result;
}
