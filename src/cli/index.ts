#!/usr/bin/env node
import type { Input, Operation } from '@/protocol';
import { operations } from '@/protocol';
import { runtimeName, version } from '@/server/version';
import { errorMessage } from '@/shared/errors';
import { ensure } from '@/shared/validate';
import {
  commandFlags,
  local,
  localCommands,
  runAgent,
  type AgentCommand,
} from './commands';
import { help } from './help';
import { parse } from './options';
import { output, outputError } from './output';

const agent = new Map<string, Operation>(
  Object.entries<Operation>(operations).filter(([, operation]) =>
    operation.roles.includes('agent'),
  ),
);

function knownFlags() {
  return new Map(
    [
      ...Array.from(agent, ([name, op]) => [
        ...(op.cli?.flags ?? []),
        ...commandFlags(name),
      ]).flat(),
      ...Object.entries(local).flatMap(([name, op]) => [
        ...op.flags,
        ...commandFlags(name),
      ]),
    ].map(({ name, type }) => [name, type] as const),
  );
}

function isLocal(name: string): name is keyof typeof local {
  return Object.hasOwn(local, name);
}

function inputOf(
  name: string,
  op: Operation,
  argument: string | undefined,
  flags: ReadonlyMap<string, string>,
) {
  const { positional, flags: inputs = [] } = op.cli ?? {};
  ensure(
    positional || argument === undefined,
    `${name} does not accept a positional argument.`,
  );
  ensure(
    !positional?.required || argument,
    `Specify ${positional?.description}. Run humagent ${name} --help.`,
  );
  const input: Record<string, string | boolean> = {};
  if (argument !== undefined && positional) input[positional.field] = argument;
  for (const { name, field, type } of inputs) {
    const value = flags.get(name);
    if (value !== undefined) input[field] = type === 'boolean' ? true : value;
  }
  const parsed = op.input.safeParse(input);
  ensure(parsed.success, `Invalid arguments for ${name}. Run humagent --help.`);
  return parsed.data as Input<AgentCommand>;
}

async function main() {
  const options = parse(process.argv.slice(2), knownFlags());
  const { flags, positional } = options;
  if (flags.has('version')) {
    if (flags.has('json')) await output({ version });
    else console.log(version);
    return;
  }
  const [first, second] = positional;
  if (!first || first === 'help' || flags.has('help')) {
    console.log(help(agent));
    return;
  }
  if (runtimeName === 'node')
    ensure(
      Number(process.versions.node.split('.')[0]) >= 24,
      'Use Node.js 24 or later, or run this command with Bun 1.4.4 or later.',
    );

  const name = agent.has(first) || isLocal(first) ? first : 'wait';
  const explicit = name === first;
  const argument = explicit ? second : first;
  ensure(
    positional.length <= (explicit ? 2 : 1),
    'Too many arguments. Quote file paths that contain spaces.',
  );
  const operation = agent.get(name);
  const inputs =
    operation?.cli?.flags ?? (isLocal(name) ? local[name].flags : []);
  const allowed = new Set([
    'home',
    'json',
    ...[...inputs, ...commandFlags(name)].map((flag) => flag.name),
  ]);
  for (const key of flags.keys())
    ensure(allowed.has(key), `--${key} is not valid for ${name}.`);

  if (isLocal(name)) {
    ensure(
      argument === undefined,
      `${name} does not accept a positional argument.`,
    );
    await localCommands[name](options);
  } else {
    ensure(operation, 'Unknown operation');
    await runAgent(
      name as AgentCommand,
      inputOf(name, operation, argument, flags),
      options,
    );
  }
}

main().catch(async (error) => {
  await outputError(errorMessage(error));
  process.exitCode = 1;
});
