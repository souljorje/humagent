import type {
  AcceptanceIntent,
  Confirmation,
  Outcome,
} from '@humagent/contracts/values';

import { agentView, type Artifact } from '#artifact';

import { type Actor, authorize } from './access';
import {
  change,
  getArtifact,
  ownerArtifact,
  ownerSnapshot,
  persistChange,
  publish,
  type WriteInput,
} from './artifacts';
import { ensure } from './errors';
import type { ApplicationPorts, Waiters } from './ports';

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
    if (waiter.reject(error)) publish(ports, artifact);
  }
}

export function send(
  ports: ApplicationPorts,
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
  ports: ApplicationPorts,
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

export function completeReceipt(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: WriteInput<'complete'>,
) {
  return change(ports, artifact, { ...input, type: 'complete' }).artifact!;
}

type ReportInput = Omit<WriteInput<'report'>, 'outcome'> &
  Outcome & { readonly artifact: string };

export function report(
  ports: ApplicationPorts,
  actor: Actor,
  input: ReportInput,
) {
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
