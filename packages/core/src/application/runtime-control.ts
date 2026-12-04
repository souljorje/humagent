import type { ApplicationPorts } from './ports';

export function stop(ports: ApplicationPorts) {
  ports.runtime.stop();
  return { stopped: true as const };
}
