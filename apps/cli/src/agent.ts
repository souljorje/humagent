import fs from 'node:fs';
import path from 'node:path';

import type { Client } from '@humagent/client';
import type { Input, Name } from '@humagent/contracts/operations';
import type { OpenedSession, WaitResult } from '@humagent/contracts/wire';
import type { AgentName as AllowedAgentName } from '@humagent/core/access';
import { MANIFEST } from '@humagent/local/assets';
import { connect } from '@humagent/local/client';
import { readRecord, waitForRelease } from '@humagent/local/record';
import { isHtml, isUrl } from '@humagent/local/sources';
import { runtimeName, runtimeVersion, version } from '@humagent/local/version';

import { openBrowser } from './browser';
import { ensure, type Options } from './options';
import { output } from './output';
import { service } from './service';

export type AgentName = AllowedAgentName<Name>;

type Runner<K extends AgentName> = (
  input: Input<K>,
  options: Options,
) => Promise<void>;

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

export async function wait(
  client: Client,
  input: Input<'wait'>,
  { flags }: Options,
) {
  let result: WaitResult | undefined;
  for await (const frame of client.wait(input)) {
    if (frame.event === 'opened')
      announce(frame, !frame.ended && !flags.has('no-open'), !input.openOnly);
    else result = frame.result;
  }
  ensure(result, 'The wait ended without a result');
  await output(
    result,
    'url' in result ? openedText(result) : undefined,
    flags.has('json'),
  );
}

async function runWait(input: Input<'wait'>, options: Options) {
  const app = isUrl(input.source);
  const source = app ? input.source : path.resolve(input.source);
  if (!input.done && !app) {
    ensure(isHtml(source), 'Specify an HTML file or a localhost app');
    ensure(fs.existsSync(source), `File not found: ${source}`);
  }
  return wait(
    (await service(options.directory)).client,
    { ...input, source },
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
    serverVersion: record?.origin === undefined ? null : record.version,
    ...(online ?? {
      note: 'The server is stopped. Use wait to resume a saved source.',
    }),
  });
}

async function stop(_: Input<'stop'>, { directory }: Options) {
  const connection = await connect(directory);
  if (!connection) return output({ stopped: true, alreadyStopped: true });
  const result = await connection.client.stop(
    {},
    { signal: AbortSignal.timeout(5000) },
  );
  await waitForRelease(directory, connection.record.pid);
  await output(result);
}

export const agentRunners: { [K in AgentName]: Runner<K> } = {
  wait: runWait,
  status,
  async end(input, { directory }) {
    const { client } = await service(directory);
    await output(
      await client.end(input, { signal: AbortSignal.timeout(REPLY_TIMEOUT) }),
    );
  },
  async clean(input, { directory }) {
    const { client } = await service(directory);
    await output(
      await client.clean(input, { signal: AbortSignal.timeout(REPLY_TIMEOUT) }),
    );
  },
  stop,
};
