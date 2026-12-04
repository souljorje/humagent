#!/usr/bin/env node
import { rpcError } from '@humagent/rpc-client/reply';
import {
  minimumRuntime,
  runtimeSupported,
  version,
} from '@humagent/runtime/version';
import { ensure } from '@humagent/shared';

import { commands } from './commands';
import { help } from './help';
import {
  END_OF_OPTIONS,
  flagArgument,
  globalFlags,
  globalOptions,
  invalidArgument,
  type Options,
  parse,
  POSITIONAL_ARGUMENT,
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
        flagArgument(key),
        value,
        `a flag for humagent ${name} (${allowed.map(flagArgument).join(', ')})`,
      );

  if (!position && argument !== undefined)
    invalidArgument(
      POSITIONAL_ARGUMENT,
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
  if (
    !first ||
    first === globalOptions.help.name ||
    flags.has(globalOptions.help.name)
  ) {
    console.log(help());
    return;
  }
  ensure(
    runtimeSupported,
    `Use Node.js ${minimumRuntime.node} or later, or run this command with Bun ${minimumRuntime.bun} or later.`,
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
    const end = args.indexOf(END_OF_OPTIONS);
    const jsonFlag = flagArgument(globalOptions.json.name);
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
