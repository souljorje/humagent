import os from 'node:os';
import path from 'node:path';

import { OperationError } from '@humagent/shared';

export function invalidArgument(
  name: string,
  value: string | undefined,
  expected: string,
): never {
  const supplied = value === undefined ? 'missing' : JSON.stringify(value);
  throw new OperationError(
    'INVALID_ARGUMENT',
    `${name} is ${supplied}. Expected ${expected}.`,
  );
}

export interface Flag {
  readonly name: string;
  readonly type: 'string' | 'boolean';
  readonly description: string;
  readonly short?: string;
  readonly value?: string;
  readonly expected?: string;
}

export const globalOptions = {
  home: {
    name: 'home',
    type: 'string',
    value: 'directory',
    expected: 'a nonempty directory path',
    description: 'Choose a private data directory.',
  },
  json: {
    name: 'json',
    type: 'boolean',
    description: 'Print machine-readable output.',
  },
  help: {
    name: 'help',
    short: '-h',
    type: 'boolean',
    description: 'Show this help.',
  },
  version: {
    name: 'version',
    short: '-v',
    type: 'boolean',
    description: 'Show the installed version.',
  },
} as const satisfies Record<string, Flag>;

export const globalFlags: readonly Flag[] = Object.values(globalOptions);

export const noOpen = {
  name: 'no-open',
  type: 'boolean',
  description: 'Print the private URL without opening it.',
} as const;

const LONG_FLAG_PREFIX = '--';
export const flagArgument = (name: string) => LONG_FLAG_PREFIX + name;
export const END_OF_OPTIONS = '--';
export const POSITIONAL_ARGUMENT = 'Positional argument';
export const SERVER_COMMAND = 'server';
const LISTED_FLAG = `a flag listed by humagent ${flagArgument(globalOptions.help.name)}`;
const shortFlags = new Map(
  globalFlags.flatMap(({ short, name }) =>
    short ? [[short, flagArgument(name)] as const] : [],
  ),
);

export interface Options {
  flags: ReadonlyMap<string, string>;
  positional: readonly string[];
  /** The private data directory. */
  directory: string;
}
/** Parse flags even when they precede the command. */
export function parse(
  args: readonly string[],
  findFlag: (key: string, command: string | undefined) => Flag | undefined,
): Options {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === END_OF_OPTIONS) {
      positional.push(...args.slice(i + 1));
      break;
    }
    const arg = shortFlags.get(token) ?? token;
    if (!arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }
    if (!arg.startsWith(LONG_FLAG_PREFIX))
      invalidArgument('Option', arg, LISTED_FLAG);
    const [key = '', ...inline] = arg.slice(LONG_FLAG_PREFIX.length).split('=');
    const flag = findFlag(key, positional[0]);
    if (!flag) invalidArgument('Option', arg, LISTED_FLAG);
    const name = flagArgument(key);
    const value = inline.length ? inline.join('=') : args[i + 1];
    if (flags.has(key))
      invalidArgument(
        name,
        flag.type === 'boolean' && !inline.length ? 'true' : value,
        'one occurrence',
      );
    if (flag.type === 'boolean') {
      if (inline.length) invalidArgument(name, value, 'a flag without a value');
      flags.set(key, 'true');
    } else {
      if (value === undefined || value.startsWith(LONG_FLAG_PREFIX))
        invalidArgument(name, value, flag.expected ?? 'a value');
      flags.set(key, value);
      if (!inline.length) i++;
    }
  }
  if (flags.get(globalOptions.home.name) === '')
    invalidArgument(
      flagArgument(globalOptions.home.name),
      '',
      globalOptions.home.expected,
    );
  const directory = path.resolve(
    flags.get(globalOptions.home.name) ??
      process.env.HUMAGENT_HOME ??
      path.join(os.homedir(), '.humagent'),
  );
  return { flags, positional, directory };
}
