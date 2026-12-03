import { toJSONSchema, type ZodMiniType } from 'zod/mini';

import {
  type AgentName,
  type Input,
  type Operation,
  operations,
} from '@/protocol/operations';
import { ensure } from '@/shared/validate';

import { agentRunners } from './agent';
import { local } from './local';
import { type Flag, noOpen, type Options } from './options';

interface Position {
  readonly field: string;
  readonly required: boolean;
  readonly description: string;
}

interface Command {
  readonly description: string;
  readonly flags: readonly Flag[];
  readonly positional?: Position;
  run(argument: string | undefined, options: Options): Promise<void>;
}

type AgentOperations = {
  [K in AgentName]: Omit<Operation, 'input'> & {
    input: ZodMiniType<Input<K>>;
  };
};
const agentOperations: AgentOperations = operations;

function agentEntry<K extends AgentName>(name: K): Command {
  const operation = agentOperations[name];
  const { properties, required } = toJSONSchema(operation.input);
  const field = operation.cli?.positional?.field;
  const position = field ? properties?.[field] : undefined;
  const positional = field && {
    field,
    required: required?.includes(field) ?? false,
    description:
      (typeof position === 'object' && position.description) || field,
  };
  const inputs = (operation.cli?.flags ?? []).map(({ name, field }) => {
    const property = properties?.[field];
    ensure(
      typeof property === 'object' &&
        (property.type === 'boolean' || property.type === 'string'),
      `Invalid CLI field: ${field}`,
    );
    const { type, title, description } = property;
    return {
      name,
      field,
      type,
      value: type === 'string' ? (title ?? field) : undefined,
      description: description ?? field,
    };
  });
  return {
    description: operation.description,
    positional: positional || undefined,
    flags: name === 'wait' ? [...inputs, noOpen] : inputs,
    run(argument, options) {
      const input: Record<string, string | boolean> = {};
      if (positional && argument !== undefined)
        input[positional.field] = argument;
      for (const { name, field, type } of inputs) {
        const value = options.flags.get(name);
        if (value !== undefined)
          input[field] = type === 'boolean' ? true : value;
      }
      const parsed = operation.input.safeParse(input);
      ensure(
        parsed.success,
        `Invalid arguments for ${name}. Run humagent --help.`,
      );
      return agentRunners[name](parsed.data, options);
    },
  };
}

export const commands = new Map<string, Command>([
  ...(Object.keys(agentRunners) as AgentName[]).map(
    (name) => [name, agentEntry(name)] as const,
  ),
  ...Object.entries(local),
]);
