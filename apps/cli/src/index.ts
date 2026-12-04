#!/usr/bin/env node
import { rpcError } from '@humagent/client/reply';
import { runtimeName, version } from '@humagent/local/version';
import { ensure } from '@humagent/shared';

import { commands } from './commands';
import { help } from './help';
import {
  globalFlags,
  globalOptions,
  invalidArgument,
  type Options,
  parse,
} from './options';
import { output, outputError } from './output';

const knownFlags = new Map(
  [
    ...globalFlags,
    ...Array.from(commands.values()).flatMap(({ flags }) => flags),
  ].map((flag) => [flag.name, flag] as const),
);

function resolveCommand(first: string, { flags, positional }: Options) {
  const name = commands.has(first) ? first : 'wait';
  const explicit = name === first;
  const argument = explicit ? positional[1] : first;
  const extra = positional[explicit ? 2 : 1];
  const command = commands.get(name)!;
  const position = command.positional;
  if (extra !== undefined)
    invalidArgument(
      'Extra positional argument',
      extra,
      'one quoted positional argument',
    );
  const allowed = [...globalFlags, ...command.flags].map((flag) => flag.name);
  for (const [key, value] of flags)
    if (!allowed.includes(key))
      invalidArgument(
        '--' + key,
        value,
        `a flag for humagent ${name} (${allowed.map((name) => '--' + name).join(', ')})`,
      );

  if (!position && argument !== undefined)
    invalidArgument(
      'Positional argument',
      argument,
      `no positional argument for humagent ${name}`,
    );
  if (position?.required && argument === undefined)
    invalidArgument(`<${position.field}>`, argument, position.expected);
  return { command, argument };
}

async function run(options: Options) {
  const { flags, positional } = options;
  if (flags.has(globalOptions.version.name)) {
    if (flags.has(globalOptions.json.name)) await output({ version });
    else console.log(version);
    return;
  }
  const [first] = positional;
  if (!first || first === 'help' || flags.has(globalOptions.help.name)) {
    console.log(help());
    return;
  }
  if (runtimeName === 'node')
    ensure(
      Number(process.versions.node.split('.')[0]) >= 26,
      'Use Node.js 26 or later, or run this command with Bun 1.4.4 or later.',
      'UNSUPPORTED_RUNTIME',
    );

  const { command, argument } = resolveCommand(first, options);
  await command.run(argument, options);
}

async function main(args: readonly string[]) {
  let options: Options | undefined;
  try {
    options = parse(
      args,
      (key, name) =>
        (name && commands.get(name)?.flags.find((flag) => flag.name === key)) ||
        knownFlags.get(key),
    );
    await run(options);
  } catch (error) {
    // A malformed invocation can fail before the parser returns its flags.
    const end = args.indexOf('--');
    const jsonFlag = '--' + globalOptions.json.name;
    const json =
      options?.flags.has(globalOptions.json.name) ??
      (end === -1 ? args : args.slice(0, end)).some(
        (arg) => arg === jsonFlag || arg.startsWith(jsonFlag + '='),
      );
    await outputError(rpcError(error), json, options?.directory);
    process.exitCode = 1;
  }
}

main(process.argv.slice(2));
