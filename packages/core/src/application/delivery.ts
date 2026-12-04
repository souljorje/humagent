import type { Input, Output } from '@humagent/contracts/operations';

import { agentView, type Artifact } from '#artifact';
import { ensure } from '#errors';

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
    if (result.status === 'delivery') {
      waiter.resolve({ ...result.delivery, artifact: id });
      publish(ports, result.artifact);
    }
  } catch (error) {
    if (waiter.reject(error)) publish(ports, artifact);
  }
}

export function send(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'send'>,
): Output<'send'> {
  authorize(ports, 'send', actor);
  const { artifact, ...outcome } = change(ports, ownerArtifact(ports, actor), {
    ...input,
    type: 'send',
  });
  if (outcome.status === 'accepted') deliver(ports, artifact, false);
  return { ...ownerSnapshot(ports, artifact), ...outcome };
}

export function confirm(
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<'confirm'>,
): Output<'confirm'> {
  authorize(ports, 'confirm', actor);
  const { artifact, ...outcome } = change(ports, ownerArtifact(ports, actor), {
    ...input,
    type: 'confirm',
  });
  if (outcome.status === 'accepted' && outcome.mode === 'live')
    deliver(ports, artifact, false);
  return { ...ownerSnapshot(ports, artifact), ...outcome };
}

export function completeReceipt(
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

function selectItem(review?: string, instruction?: string) {
  if (review && !instruction) return { kind: 'review' as const, id: review };
  ensure(instruction && !review, 'Specify one review or instruction');
  return { kind: 'instruction' as const, id: instruction };
}

export function report(
  ports: ApplicationPorts,
  actor: Actor,
  { artifact, review, instruction, ...input }: Input<'report'>,
) {
  authorize(ports, 'report', actor);
  const item = selectItem(review, instruction);
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'report',
    ...input,
    item,
    responseId: ports.ids.next(),
    retentionMs: ports.completedRetentionMs,
  });
  return agentStatus(ports, result.artifact);
}

export function respond(
  ports: ApplicationPorts,
  actor: Actor,
  { artifact, review, instruction, ...input }: Input<'respond'>,
) {
  authorize(ports, 'respond', actor);
  const item = selectItem(review, instruction);
  const result = change(ports, getArtifact(ports, artifact), {
    type: 'respond',
    ...input,
    item,
    responseId: ports.ids.next(),
  });
  return agentStatus(ports, result.artifact);
}

export function agentStatus(
  ports: { readonly waiters: Pick<Waiters, 'current'>; now(): number },
  artifact: Artifact,
) {
  return agentView(artifact, !!ports.waiters.current(artifact.id), ports.now());
}
