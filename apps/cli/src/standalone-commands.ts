import fs from 'node:fs';
import path from 'node:path';

import textEdit from '@humagent/browser/text-edit.json';
import { MAX_PORT } from '@humagent/contracts/runtime-discovery';
import { demoSource, EXAMPLES } from '@humagent/runtime/assets';
import { createServer } from '@humagent/runtime/server';
import {
  runtimeName,
  runtimeVersion,
  version,
} from '@humagent/runtime/version';
import { commentTool, formTool, instructionTool } from '@humagent/shared';

import { wait } from './agent';
import {
  flagArgument,
  globalOptions,
  invalidArgument,
  type Options,
  SERVER_COMMAND,
} from './options';
import { output } from './output';
import { cliFlagName } from './presentation';
import { service } from './service';

const PORT_ENV = 'HUMAGENT_PORT';
const portFlag = {
  name: 'port',
  type: 'string',
  value: 'port',
  description: 'Loopback port or 0 for a free port.',
  expected: `an integer from 0 to ${MAX_PORT}`,
} as const;

export const standaloneCommands = {
  [SERVER_COMMAND]: {
    description: 'Run the private server in the foreground.',
    flags: [portFlag],
    run: server,
  },
  demo: {
    description: 'Open the editable demo.',
    run: demo,
  },
  tools: {
    description: 'List the tools and how to apply their reviews.',
    flags: [],
    run: tools,
  },
} as const;

/** The enabled tools: the core Comment and page forms, then the built-in plugins. */
const TOOLS = [commentTool, formTool, instructionTool, textEdit];

async function tools(_argument: string | undefined, { flags }: Options) {
  const text = TOOLS.map(
    ({ id, label, guidance }) => `${label} (${id})\n  ${guidance}`,
  ).join('\n\n');
  await output(TOOLS, text, flags.has(globalOptions.json.name));
}

async function demo(_argument: string | undefined, options: Options) {
  const source = demoSource(options.directory);
  fs.cpSync(EXAMPLES, path.dirname(source), { recursive: true, force: false });
  await wait(
    (await service(options.directory)).client,
    {
      source,
      openOnly: true,
      network: options.flags.has(cliFlagName('wait', 'network')),
    },
    options,
  );
}

async function server(
  _argument: string | undefined,
  { flags, directory }: Options,
) {
  const explicit = flags.get(portFlag.name);
  const configured = explicit ?? process.env[PORT_ENV];
  const port = configured === undefined ? undefined : Number(configured);
  if (
    port !== undefined &&
    (!configured?.trim() ||
      !Number.isInteger(port) ||
      port < 0 ||
      port > MAX_PORT)
  )
    invalidArgument(
      explicit !== undefined ? flagArgument(portFlag.name) : PORT_ENV,
      configured,
      portFlag.expected,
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
