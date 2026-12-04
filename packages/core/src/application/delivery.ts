import type {
  AcceptanceIntent,
  Confirmation,
  Outcome,
} from '@humagent/contracts/values';

import { agentView, type Artifact } from '#session';

import { type Actor, authorize } from './access';
import { ensure } from './errors';
import type { ApplicationPorts, Waiters } from './ports';
import {
  change,
  getArtifact,
  ownerArtifact,
  ownerSnapshot,
  publish,
  publishCurrent,
  type WriteInput,
} from './sessions';

type DeliveryPorts = Pick<
  ApplicationPorts,
  'storage' | 'notifications' | 'waiters' | 'ids' | 'now'
>;

export function deliver(
  ports: DeliveryPorts,
  artifact: Artifact,
  resume: boolean,
) {
  const { id } = artifact;
  const waiter = ports.waiters.current(id);
  if (!waiter) return;
  try {
    const result = change(ports, artifact, {
      type: 'take',
      receipt: ports.ids.next(),
      resume,
    });
    if (result.delivery) {
      waiter.resolve({ ...result.delivery, artifact: id });
      publish(ports, result.artifact!);
    } else if (artifact.ended) {
      waiter.resolve({ status: 'ended', artifact: id });
      publish(ports, artifact);
    }
  } catch (error) {
    if (waiter.reject(error)) publishCurrent(ports, id);
  }
}

export function send(
  ports: DeliveryPorts,
  actor: Actor,
  input: AcceptanceIntent,
) {
  authorize('send', actor);
  const artifact = ownerArtifact(ports, actor);
  const result = change(ports, artifact, { ...input, type: 'send' });
  const accepted = result.artifact!;
  if (accepted !== artifact) deliver(ports, accepted, false);
  return { ...ownerSnapshot(accepted), submission: result.submission! };
}

export function confirm(
  ports: DeliveryPorts,
  actor: Actor,
  input: Confirmation,
) {
  authorize('confirm', actor);
  const artifact = ownerArtifact(ports, actor);
  const {
    artifact: accepted,
    reviewId,
    submission,
  } = change(ports, artifact, {
    ...input,
    type: 'confirm',
  });
  ensure(
    accepted && reviewId,
    'INTERNAL_ERROR',
    'The confirmed review has no ID',
  );
  if (submission && accepted !== artifact) deliver(ports, accepted, false);
  return { ...ownerSnapshot(accepted), reviewId };
}

export function complete(
  ports: DeliveryPorts,
  actor: Actor,
  id: string,
  receipt: string,
  attempt?: string,
) {
  authorize('wait', actor);
  return change(ports, getArtifact(ports, id), {
    type: 'complete',
    receipt,
    attempt,
  }).artifact!;
}

type ReportInput = Omit<WriteInput<'report'>, 'outcome'> &
  Outcome & { readonly artifact: string };

export function report(ports: DeliveryPorts, actor: Actor, input: ReportInput) {
  authorize('report', actor);
  const { artifact, state, note, ...target } = input;
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'report',
    ...target,
    outcome: { state, ...(note === undefined ? {} : { note }) },
  });
  return agentStatus(ports, result.artifact!);
}

export function agentStatus(
  ports: { readonly waiters: Pick<Waiters, 'current'> },
  artifact: Artifact,
) {
  return agentView(artifact, !!ports.waiters.current(artifact.id));
}
