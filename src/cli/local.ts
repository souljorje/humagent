import fs from 'node:fs';
import path from 'node:path';

import { demoSource, EXAMPLES } from '@/server/assets';
import { createServer } from '@/server/server';
import { runtimeName, runtimeVersion, version } from '@/server/version';
import { ensure } from '@/shared/validate';

import { wait } from './agent';
import { noOpen, type Options } from './options';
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
