import type { AgentInput } from '@humagent/contracts/capabilities';

import { agentStatus, getArtifact } from '#application/artifacts/queries';
import { persistChange, publish } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';

function releaseAttempt(
  ports: ApplicationPorts,
  {
    artifact,
    attempt,
    to,
  }: AgentInput<'release'> & Partial<Pick<AgentInput<'transfer'>, 'to'>>,
) {
  const { artifact: next } = persistChange(
    ports,
    getArtifact(ports, artifact),
    {
      type: 'release',
      attempt,
      replacement: to,
    },
  );
  ports.waiters.current(artifact)?.resolve({ status: 'interrupted', artifact });
  publish(ports, next);
  return agentStatus(ports, next);
}

export function release(ports: ApplicationPorts, input: AgentInput<'release'>) {
  return releaseAttempt(ports, {
    artifact: input.artifact,
    attempt: input.attempt,
  });
}

export function transfer(
  ports: ApplicationPorts,
  input: AgentInput<'transfer'>,
) {
  return releaseAttempt(ports, input);
}
