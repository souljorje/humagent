import fs from 'node:fs';
import path from 'node:path';
import type {
  Client,
  Input,
  Name,
  OpenedSession,
  WaitResult,
  operations,
} from '@/protocol';
import { EXAMPLES, MANIFEST } from '@/server/assets';
import { connect } from '@/server/client';
import { isHtml, isUrl } from '@/server/pages/sources';
import { readRecord, stopLegacyServer } from '@/server/record';
import { createServer } from '@/server/server';
import { runtimeName, runtimeVersion, version } from '@/server/version';
import { ensure } from '@/shared/validate';

import { openBrowser } from './browser';
import type { Options } from './options';
import { output } from './output';
import { service } from './service';

export type AgentCommand = {
  [K in Name]: 'agent' extends (typeof operations)[K]['roles'][number]
    ? K
    : never;
}[Name];
export const local = {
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
  },
  demo: {
    description: 'Open the editable demo.',
    flags: [
      {
        name: 'network',
        type: 'boolean',
        description: 'Allow external resources in trusted HTML.',
      },
    ],
  },
} as const;

const REPLY_TIMEOUT = 65000;

const noOpen = {
  name: 'no-open',
  type: 'boolean',
  description: 'Print the private URL without opening it.',
} as const;

export function commandFlags(name: string) {
  return name === 'wait' || name === 'demo' ? [noOpen] : [];
}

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
      announce(frame, !flags.has('no-open'), !input.openOnly);
    else result = frame.result;
  }
  ensure(result, 'The wait ended without a result');
  await output(result, 'url' in result ? openedText(result) : undefined);
}

async function demo(options: Options) {
  const destination = path.join(options.directory, 'demos', version);
  fs.cpSync(EXAMPLES, destination, { recursive: true, force: false });
  await wait(
    (await service(options.directory)).client,
    {
      source: path.join(destination, 'index.html'),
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
  await output({
    version,
    runtime: runtimeName,
    runtimeVersion,
    dataDirectory: directory,
    filesPresent: fs.existsSync(MANIFEST),
    serverRunning: !!connection,
    serverVersion: readRecord(directory)?.version ?? null,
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
  await output(
    await connection.client.stop({}, { signal: AbortSignal.timeout(5000) }),
  );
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
      void runtime.close().then(() => process.exit(0));
    });
  await output({
    status: 'listening',
    origin: runtime.origin,
    runtime: runtimeName,
    runtimeVersion,
    version,
  });
}

export const localCommands = { server, demo };

type Runner<K extends AgentCommand> = (
  input: Input<K>,
  options: Options,
) => Promise<void>;

function runRemote<K extends AgentCommand>(name: K): Runner<K> {
  return async (input, options) => {
    if (name === 'wait') {
      const args = input as Input<'wait'>;
      const source = isUrl(args.source)
        ? args.source
        : path.resolve(args.source);
      if (!args.done) {
        ensure(!isUrl(source) && isHtml(source), 'Specify an HTML file');
        ensure(fs.existsSync(source), `File not found: ${source}`);
      }
      await wait(
        (await service(options.directory)).client,
        { ...args, source },
        options,
      );
      return;
    }
    const { client } = await service(options.directory);
    const result = await client[name](input as never, {
      signal: AbortSignal.timeout(REPLY_TIMEOUT),
    });
    await output(result);
  };
}

const overrides: Partial<{ [K in AgentCommand]: Runner<K> }> = { status, stop };

export function runAgent<K extends AgentCommand>(
  name: K,
  input: Input<K>,
  options: Options,
) {
  const runner: Runner<K> = overrides[name] ?? runRemote(name);
  return runner(input, options);
}
