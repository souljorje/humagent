import type { AgentInput } from '@humagent/contracts/capabilities';

import { agentStatus, requireArtifact } from '#application/artifacts/queries';
import { notifyWatchers, persistArtifactTransition } from '#application/commit';
import type { ApplicationPorts } from '#application/ports';

export function releaseAgentClaim(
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
