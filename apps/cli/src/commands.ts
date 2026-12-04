import { cliCapability, cliFlagName } from '@humagent/contracts/operations';
import type { AgentName } from '@humagent/contracts/roles';
import { ensure } from '@humagent/shared';
import { toJSONSchema } from 'zod/mini';

import { agentRunners } from './agent';
import { local } from './local';
import {
  type Flag,
  flagArgument,
  invalidArgument,
  noOpen,
  type Options,
  POSITIONAL_ARGUMENT,
} from './options';

interface Position {
  readonly field: string;
  readonly required: boolean;
  readonly expected: string;
}

interface Command {
  readonly description: string;
  readonly flags: readonly Flag[];
  readonly positional?: Position;
  run(argument: string | undefined, options: Options): Promise<void>;
}

function shape(property: {
  readonly description?: string;
  readonly enum?: readonly unknown[];
  readonly pattern?: string;
  readonly minLength?: number;
}) {
  if (property.enum)
    return property.enum.map((item) => JSON.stringify(item)).join(', ');
  if (property.pattern) return `a value matching ${property.pattern}`;
  if (property.minLength) return property.description ?? 'a nonempty string';
  return property.description ?? 'a string';
}

function agentEntry<K extends AgentName>(name: K): Command {
  const operation = cliCapability(name);
  const { properties, required } = toJSONSchema(operation.input);
  const field = operation.cli?.positional;
  const position = field ? properties?.[field] : undefined;
  const positional = field && {
    field,
    required: required?.includes(field) ?? false,
    expected: typeof position === 'object' ? shape(position) : field,
  };
  const inputs = (operation.cli?.flags ?? []).map(({ name, field }) => {
    const property = properties?.[field];
    ensure(
      typeof property === 'object' &&
        (property.type === 'boolean' || property.type === 'string') &&
        property.description,
      `Invalid CLI field: ${field}`,
      'ERROR',
    );
    const { type, title, description, enum: values } = property;
    return {
      name,
      field,
      type,
      value:
        type === 'string' ? (values?.join('|') ?? title ?? field) : undefined,
      description,
      expected: shape(property),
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
      if (!parsed.success) {
        const issue =
          parsed.error.issues.find(
            ({ path }) =>
              typeof path[0] === 'string' && Object.hasOwn(input, path[0]),
          ) ?? parsed.error.issues[0];
        const field = issue?.path[0];
        const flag = inputs.find(({ field: key }) => key === field);
        if (flag)
          invalidArgument(
            flagArgument(flag.name),
            options.flags.get(flag.name),
            flag.expected,
          );
        invalidArgument(
          positional ? `<${positional.field}>` : POSITIONAL_ARGUMENT,
          argument,
          positional ? positional.expected : 'no positional argument',
        );
      }
      return agentRunners[name](parsed.data, options);
    },
  };
}

const wait = agentEntry('wait');
const network = cliFlagName('wait', 'network');

export const commands = new Map<string, Command>([
  ...(Object.keys(agentRunners) as AgentName[]).map(
    (name) => [name, name === 'wait' ? wait : agentEntry(name)] as const,
  ),
  ...Object.entries({
    ...local,
    demo: {
      ...local.demo,
      flags: wait.flags.filter(
        ({ name }) => name === network || name === noOpen.name,
      ),
    },
  }),
]);
