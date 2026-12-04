import {
  type AgentInput,
  type AgentName,
  capabilities,
} from '@humagent/contracts/capabilities';
import { ensure } from '@humagent/shared';

interface CliOptions<Field extends string> {
  readonly positional?: Field;
  readonly rename?: Readonly<Partial<Record<Field, string>>>;
}

const presentation = {
  wait: { positional: 'source', rename: { openOnly: 'no-wait' } },
  status: { positional: 'artifact' },
  clean: { positional: 'artifact' },
  query: { positional: 'artifact' },
  report: { positional: 'artifact' },
  respond: { positional: 'artifact' },
  release: { positional: 'artifact' },
  rebind: { positional: 'artifact' },
  transfer: { positional: 'artifact', rename: { attempt: 'from' } },
  stop: {},
} satisfies {
  [K in AgentName]: CliOptions<Extract<keyof AgentInput<K>, string>>;
};

export function cliMetadata(operation: AgentName) {
  const { positional, rename = {} }: CliOptions<string> =
    presentation[operation];
  const flags = Object.keys(capabilities.agent[operation].input.shape)
    .filter((field) => field !== positional)
    .map((field) => ({
      field,
      name:
        rename[field] ??
        field.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()),
    }));
  return { positional, flags };
}

export function cliFlagName<K extends AgentName>(
  operation: K,
  field: Extract<keyof AgentInput<K>, string>,
) {
  const flag = cliMetadata(operation).flags.find(
    (item) => item.field === field,
  );
  ensure(flag, `Unknown CLI flag for ${operation}.${field}`, 'ERROR');
  return flag.name;
}
