import os from 'node:os';
import path from 'node:path';

export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function ensure(
  value: unknown,
  message: string,
  code = 'ERROR',
): asserts value {
  if (!value) throw new CliError(code, message);
}

export function invalidArgument(
  name: string,
  value: string | undefined,
  expected: string,
): never {
  const supplied = value === undefined ? 'missing' : JSON.stringify(value);
  throw new CliError(
    'INVALID_ARGUMENT',
    `${name} is ${supplied}. Expected ${expected}.`,
  );
}

export interface Flag {
  readonly name: string;
  readonly type: 'string' | 'boolean';
  readonly description: string;
  readonly value?: string;
  readonly expected?: string;
  readonly alias?: string;
}

export const globalFlags: readonly Flag[] = [
  {
    name: 'home',
    type: 'string',
    value: 'directory',
    expected: 'a nonempty directory path',
    description: 'Choose a private data directory.',
  },
  {
    name: 'json',
    type: 'boolean',
    description: 'Print machine-readable output.',
  },
  {
    name: 'help',
    type: 'boolean',
    alias: '-h',
    description: 'Show this help.',
  },
  {
    name: 'version',
    type: 'boolean',
    alias: '-v',
    description: 'Show the installed version.',
  },
];

export const noOpen = {
  name: 'no-open',
  type: 'boolean',
  description: 'Print the private URL without opening it.',
} as const;

const aliases = new Map(
  globalFlags.flatMap(({ alias, name }) =>
    alias ? [[alias, '--' + name] as const] : [],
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
    let arg = args[i]!;
    if (arg === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    arg = aliases.get(arg) ?? arg;
    if (!arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }
    if (!arg.startsWith('--'))
      invalidArgument('Option', arg, 'a flag listed by humagent --help');
    const [key = '', ...inline] = arg.slice(2).split('=');
    const flag = findFlag(key, positional[0]);
    if (!flag)
      invalidArgument('Option', arg, 'a flag listed by humagent --help');
    const name = '--' + key;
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
      if (value === undefined || value.startsWith('--'))
        invalidArgument(name, value, flag.expected ?? 'a value');
      flags.set(key, value);
      if (!inline.length) i++;
    }
  }
  if (flags.get('home') === '')
    invalidArgument('--home', '', 'a nonempty directory path');
  const directory = path.resolve(
    flags.get('home') ??
      process.env.HUMAGENT_HOME ??
      path.join(os.homedir(), '.humagent'),
  );
  return { flags, positional, directory };
}
