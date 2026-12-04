import fs from 'node:fs';
import path from 'node:path';

import {
  commentTool,
  formTool,
  type ToolInfo,
} from '@humagent/contracts/values';
import { demoSource, EXAMPLES } from '@humagent/local/assets';
import { createServer } from '@humagent/local/server';
import { runtimeName, runtimeVersion, version } from '@humagent/local/version';
import textEdit from '@humagent/workspace/text-edit.json';

import { wait } from './agent';
import { invalidArgument, noOpen, type Options } from './options';
import { output } from './output';
import { service } from './service';

export const local = {
  server: {
    description: 'Run the private server in the foreground.',
    flags: [
      {
        name: 'port',
        type: 'string',
        value: 'port',
        description: 'Loopback port or 0 for a free port.',
        expected: 'an integer from 0 to 65535',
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
  tools: {
    description: 'List the tools and how to apply their reviews.',
    flags: [],
    run: tools,
  },
} as const;

/** The enabled tools: the core Comment and page forms, then the built-in plugins. */
const TOOLS: readonly ToolInfo[] = [commentTool, formTool, textEdit];

async function tools(_argument: string | undefined, { flags }: Options) {
  const text = TOOLS.map(
    ({ id, label, guidance }) => `${label} (${id})\n  ${guidance}`,
  ).join('\n\n');
  await output(TOOLS, text, flags.has('json'));
}

async function demo(_argument: string | undefined, options: Options) {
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

async function server(
  _argument: string | undefined,
  { flags, directory }: Options,
) {
  const configured = flags.get('port') ?? process.env.HUMAGENT_PORT;
  const port = configured === undefined ? undefined : Number(configured);
  if (
    port !== undefined &&
    (!configured?.trim() || !Number.isInteger(port) || port < 0 || port > 65535)
  )
    invalidArgument(
      flags.has('port') ? '--port' : 'HUMAGENT_PORT',
      configured,
      'an integer from 0 to 65535',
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
