#!/usr/bin/env node
import { runtimeName, version } from '@/server/version';
import { errorMessage } from '@/shared/errors';
import { ensure } from '@/shared/validate';

import { commands } from './commands';
import { help } from './help';
import { parse } from './options';
import { output, outputError } from './output';

const knownFlags = new Map(
  Array.from(commands.values()).flatMap(({ flags }) =>
    flags.map(({ name, type }) => [name, type] as const),
  ),
);

async function main() {
  const options = parse(process.argv.slice(2), knownFlags);
  const { flags, positional } = options;
  if (flags.has('version')) {
    if (flags.has('json')) await output({ version });
    else console.log(version);
    return;
  }
  const [first, second] = positional;
  if (!first || first === 'help' || flags.has('help')) {
    console.log(help());
    return;
  }
  if (runtimeName === 'node')
    ensure(
      Number(process.versions.node.split('.')[0]) >= 24,
      'Use Node.js 24 or later, or run this command with Bun 1.4.4 or later.',
    );

  const name = commands.has(first) ? first : 'wait';
  const explicit = name === first;
  const argument = explicit ? second : first;
  ensure(
    positional.length <= (explicit ? 2 : 1),
    'Too many arguments. Quote file paths that contain spaces.',
  );
  const command = commands.get(name)!;
  const allowed = new Set([
    'home',
    'json',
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
  await command.run(argument, options);
}

main().catch(async (error) => {
  await outputError(errorMessage(error));
  process.exitCode = 1;
});
