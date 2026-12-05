import type { AgentInput } from '@humagent/contracts/capabilities';

import { requireArtifact } from '#application/artifacts/queries';
import {
  committedProgress,
  notifyWatchers,
  persistArtifactTransition,
} from '#application/commit';
import type { ApplicationPorts } from '#application/ports';

function changeAgentClaim(
  ports: ApplicationPorts,
  { artifact, claim }: AgentInput<'release'>,
  replacement?: string,
) {
  const { artifact: next } = persistArtifactTransition(
    ports,
    requireArtifact(ports, artifact),
    {
      type: 'release',
      claim,
      replacement,
    },
  );
  ports.listeners
    .current(artifact)
    ?.resolve({ status: 'interrupted', artifact });
  const snapshot = notifyWatchers(ports, next);
  return { artifact: next, progress: committedProgress(ports, next, snapshot) };
}

export function release(ports: ApplicationPorts, input: AgentInput<'release'>) {
  const { progress } = changeAgentClaim(ports, input);
  return { claim: null, progress };
}

export function transfer(
  ports: ApplicationPorts,
  input: AgentInput<'transfer'>,
) {
  const { artifact, progress } = changeAgentClaim(ports, input, input.to);
  return { claim: artifact.claim!.id, progress };
}
