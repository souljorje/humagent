import type { AgentInput, AgentResult } from '@humagent/contracts/capabilities';

import type { ApplicationPorts } from './ports';

export const stop: (
  ports: ApplicationPorts,
  input: AgentInput<'stop'>,
) => AgentResult<'stop'> = (ports) => {
  ports.runtime.stop();
  return { stopped: true };
};
