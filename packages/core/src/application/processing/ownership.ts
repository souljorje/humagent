import type { AgentInput } from '@humagent/contracts/capabilities';

import { agentStatus, requireArtifact } from '#application/artifacts/queries';
import { notifyWatchers, persistArtifactTransition } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';

function releaseAgentClaim(
  ports: ApplicationPorts,
  {
    artifact,
    claim,
    to,
  }: AgentInput<'release'> & Partial<Pick<AgentInput<'transfer'>, 'to'>>,
) {
  const { artifact: next } = persistArtifactTransition(
    ports,
    requireArtifact(ports, artifact),
    {
      type: 'release',
      claim,
      replacement: to,
    },
  );
  ports.waiters.current(artifact)?.resolve({ status: 'interrupted', artifact });
  notifyWatchers(ports, next);
  return agentStatus(ports, next);
}

export function release(ports: ApplicationPorts, input: AgentInput<'release'>) {
  return releaseAgentClaim(ports, {
    artifact: input.artifact,
    claim: input.claim,
  });
}

export function transfer(
  ports: ApplicationPorts,
  input: AgentInput<'transfer'>,
) {
  return releaseAgentClaim(ports, input);
}
