import fs from 'node:fs';
import path from 'node:path';

import { toJSONSchema } from 'zod/mini';

import {
  type Client,
  type Input,
  type Name,
  type OpenedSession,
  type Operation,
  operations,
  type WaitResult,
} from '@/protocol';
import { demoSource, EXAMPLES, MANIFEST } from '@/server/assets';
import { connect } from '@/server/client';
import { isHtml, isUrl } from '@/server/pages/sources';
import { readRecord, stopLegacyServer, waitForRelease } from '@/server/record';
import { createServer } from '@/server/server';
import { runtimeName, runtimeVersion, version } from '@/server/version';
import { ensure } from '@/shared/validate';

import { openBrowser } from './browser';
import type { Options } from './options';
import { output } from './output';
import { service } from './service';

type AgentCommand = {
  [K in Name]: 'agent' extends (typeof operations)[K]['roles'][number]
    ? K
    : never;
}[Name];

interface Flag {
  readonly name: string;
  readonly type: 'string' | 'boolean';
  readonly description: string;
  readonly value?: string;
}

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

const noOpen = {
  name: 'no-open',
  type: 'boolean',
  description: 'Print the private URL without opening it.',
} as const;

const local = {
  server: {
    description: 'Run the private server in the foreground.',
    flags: [
      {
        name: 'port',
        type: 'string',
        value: 'port',
        description: 'Loopback port or 0 for a free port.',
      },
    ],
    run: server,
  },
  demo: {
    description: 'Open the editable demo.',
    flags: [
      {
        name: 'network',
        type: 'boolean',
        description: 'Allow external resources in trusted HTML.',
      },
      noOpen,
    ],
    run: demo,
  },
} as const;

const REPLY_TIMEOUT = 65000;

function openedText(opened: OpenedSession) {
  return `Open this private URL in your browser:\n${opened.url}\n\nSession: ${opened.session}\nSource: ${opened.source.value}\n\n${opened.note}`;
}

function announce(
  opened: OpenedSession,
  shouldOpen: boolean,
  waiting: boolean,
) {
  process.stderr.write(
    `${openedText(opened)}\n${waiting ? 'Waiting until the user sends feedback or ends the session.\n' : ''}`,
  );
  if (shouldOpen && !opened.viewing) openBrowser(opened.url);
}

async function wait(client: Client, input: Input<'wait'>, { flags }: Options) {
  let result: WaitResult | undefined;
  for await (const frame of client.wait(input)) {
    if (frame.event === 'opened')
      announce(frame, !frame.ended && !flags.has('no-open'), !input.openOnly);
    else result = frame.result;
  }
  ensure(result, 'The wait ended without a result');
  await output(result, 'url' in result ? openedText(result) : undefined);
}

async function demo(options: Options) {
  const source = demoSource(options.directory);
  fs.cpSync(EXAMPLES, path.dirname(source), { recursive: true, force: false });
  await wait(
    (await service(options.directory)).client,
    {
      source,
      openOnly: true,
      network: options.flags.has('network'),
    },
    options,
  );
}

async function status(input: Input<'status'>, { directory }: Options) {
  const connection = await connect(directory);
  const online = await connection?.client.status(input, {
    signal: AbortSignal.timeout(REPLY_TIMEOUT),
  });
  if (online && input.session) return output(online);
  const record = readRecord(directory);
  await output({
    version,
    runtime: runtimeName,
    runtimeVersion,
    dataDirectory: directory,
    filesPresent: fs.existsSync(MANIFEST),
    serverRunning: !!connection,
    serverVersion:
      record?.origin === undefined ? null : (record.version ?? null),
    ...(online ?? {
      note: 'The server is stopped. Use wait to resume a saved source.',
    }),
  });
}

async function stop(_: Input<'stop'>, { directory }: Options) {
  const connection = await connect(directory);
  if (!connection) return output({ stopped: true, alreadyStopped: true });
  if (connection.version !== version || !connection.rpcStop) {
    await stopLegacyServer(directory, connection.record);
    return output({ stopped: true });
  }
  const result = await connection.client.stop(
    {},
    { signal: AbortSignal.timeout(5000) },
  );
  await waitForRelease(directory, connection.record.pid);
  await output(result);
}

async function server({ flags, directory }: Options) {
  const configured = flags.get('port') ?? process.env.HUMAGENT_PORT;
  const port = configured === undefined ? undefined : Number(configured);
  ensure(
    port === undefined ||
      (Number.isInteger(port) && port >= 0 && port <= 65535),
    'The server port must be an integer from 0 to 65535.',
  );
  const runtime = await createServer({ directory, port });
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, () => {
      runtime.close().then(() => process.exit(0));
    });
  await output({
    status: 'listening',
    origin: runtime.origin,
    runtime: runtimeName,
    runtimeVersion,
    version,
  });
}

type Runner<K extends AgentCommand> = (
  input: Input<K>,
  options: Options,
) => Promise<void>;

const overrides: Partial<{ [K in AgentCommand]: Runner<K> }> = { status, stop };

async function runAgent<K extends AgentCommand>(
  name: K,
  input: Input<K>,
  options: Options,
) {
  const runner: Runner<K> | undefined = overrides[name];
  if (runner) return runner(input, options);
  if (name === 'wait') {
    const args = input as Input<'wait'>;
    const source = isUrl(args.source) ? args.source : path.resolve(args.source);
    if (!args.done && !isUrl(source)) {
      ensure(isHtml(source), 'Specify an HTML file or a localhost app');
      ensure(fs.existsSync(source), `File not found: ${source}`);
    }
    return wait(
      (await service(options.directory)).client,
      { ...args, source },
      options,
    );
  }
  const { client } = await service(options.directory);
  const result = await client[name](input as never, {
    signal: AbortSignal.timeout(REPLY_TIMEOUT),
  });
  await output(result);
}

function agentEntry(name: AgentCommand, operation: Operation): Command {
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
      return runAgent(name, parsed.data as Input<AgentCommand>, options);
    },
  };
}

export const commands = new Map<string, Command>([
  ...Object.entries<Operation>(operations)
    .filter(([, operation]) => operation.roles.includes('agent'))
    .map(
      ([name, operation]) =>
        [name, agentEntry(name as AgentCommand, operation)] as const,
    ),
  ...Object.entries(local).map(
    ([name, { run, ...entry }]) =>
      [
        name,
        {
          ...entry,
          run: (_: string | undefined, options: Options) => run(options),
        },
      ] as const,
  ),
]);
