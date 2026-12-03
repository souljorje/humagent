import os from 'node:os';
import path from 'node:path';

export function ensure(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export interface Flag {
  readonly name: string;
  readonly type: 'string' | 'boolean';
  readonly description: string;
  readonly value?: string;
  readonly alias?: string;
}

export const globalFlags: readonly Flag[] = [
  {
    name: 'home',
    type: 'string',
    value: 'directory',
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
/** Parse the command line. `known` holds the flags of all commands. */
export function parse(
  args: readonly string[],
  known: ReadonlyMap<string, 'boolean' | 'string'>,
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
    ensure(
      arg.startsWith('--'),
      `Unknown option: ${arg}. Run humagent --help.`,
    );
    const [name, ...inline] = arg.slice(2).split('=');
    const key = name!;
    ensure(!flags.has(key), `Do not repeat --${key}.`);
    const type = known.get(key);
    ensure(type, `Unknown option: --${key}.`);
    if (type === 'boolean') {
      ensure(inline.length === 0, `--${key} does not accept a value.`);
      flags.set(key, 'true');
    } else {
      const value = inline.length ? inline.join('=') : args[++i];
      ensure(
        value !== undefined && !value.startsWith('--'),
        `Provide a value for --${key}.`,
      );
      flags.set(key, value);
    }
  }
  const directory = path.resolve(
    flags.get('home') ??
      process.env.HUMAGENT_HOME ??
      path.join(os.homedir(), '.humagent'),
  );
  return { flags, positional, directory };
}
