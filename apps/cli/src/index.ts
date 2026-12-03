#!/usr/bin/env node
import { rpcError } from '@humagent/client/reply';
import { errorMessage } from '@humagent/contracts/values';
import { runtimeName, version } from '@humagent/local/version';

import { commands } from './commands';
import { help } from './help';
import { ensure, globalFlags, type Options, parse } from './options';
import { output, outputError } from './output';

const knownFlags = new Map(
  [
    ...globalFlags,
    ...Array.from(commands.values()).flatMap(({ flags }) => flags),
  ].map(({ name, type }) => [name, type] as const),
);

function resolveCommand(first: string, { flags, positional }: Options) {
  const name = commands.has(first) ? first : 'wait';
  const explicit = name === first;
  const argument = explicit ? positional[1] : first;
  ensure(
    positional.length <= (explicit ? 2 : 1),
    'Too many arguments. Quote file paths that contain spaces.',
  );
  const command = commands.get(name)!;
  const allowed = new Set([
    ...globalFlags.map((flag) => flag.name),
    ...command.flags.map((flag) => flag.name),
  ]);
  for (const key of flags.keys())
    ensure(allowed.has(key), `--${key} is not valid for ${name}.`);

  const position = command.positional;
  ensure(
    position || argument === undefined,
    `${name} does not accept a positional argument.`,
  );
  ensure(
    !position?.required || argument,
    `Specify ${position?.description}. Run humagent ${name} --help.`,
  );
  return { command, argument };
}

async function run(options: Options) {
  const { flags, positional } = options;
  if (flags.has('version')) {
    if (flags.has('json')) await output({ version });
    else console.log(version);
    return;
  }
  const [first] = positional;
  if (!first || first === 'help' || flags.has('help')) {
    console.log(help());
    return;
  }
  if (runtimeName === 'node')
    ensure(
      Number(process.versions.node.split('.')[0]) >= 26,
      'Use Node.js 26 or later, or run this command with Bun 1.4.4 or later.',
    );

  const { command, argument } = resolveCommand(first, options);
  await command.run(argument, options);
}

async function main(args: readonly string[]) {
  let options: Options | undefined;
  try {
    options = parse(args, knownFlags);
    await run(options);
  } catch (error) {
    // A malformed invocation can fail before the parser returns its flags.
    const end = args.indexOf('--');
    const json =
      options?.flags.has('json') ??
      (end === -1 ? args : args.slice(0, end)).includes('--json');
    await outputError(errorMessage(rpcError(error)), json);
    process.exitCode = 1;
  }
}

main(process.argv.slice(2));
