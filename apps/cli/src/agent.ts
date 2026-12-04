import fs from 'node:fs';
import path from 'node:path';

import type { Client } from '@humagent/client';
import {
  cliFlagName,
  type Input,
  type Output,
} from '@humagent/contracts/operations';
import type { AgentName } from '@humagent/contracts/roles';
import type { OpenedArtifact, WaitResult } from '@humagent/contracts/wire';
import { MANIFEST } from '@humagent/local/assets';
import { connect, offlineStatus } from '@humagent/local/client';
import { readRecord, waitForRelease } from '@humagent/local/record';
import { appUrl, isHtml, isUrl } from '@humagent/local/sources';
import { runtimeName, runtimeVersion, version } from '@humagent/local/version';
import { ensure, errorMessage, isArtifactId } from '@humagent/shared';

import { openBrowser } from './browser';
import {
  flagArgument,
  globalOptions,
  invalidArgument,
  noOpen,
  type Options,
} from './options';
import { output } from './output';
import { service } from './service';

type Runner<K extends AgentName> = (
  input: Input<K>,
  options: Options,
) => Promise<void>;

const REPLY_TIMEOUT = 65000;

function sourceArgument(value: string, name: string, allowArtifact = false) {
  if (allowArtifact && isArtifactId(value)) return value;
  if (isUrl(value)) {
    try {
      appUrl(value);
      return value;
    } catch (error) {
      invalidArgument(
        name,
        value,
        `a valid localhost app URL. ${errorMessage(error)}`,
      );
    }
  }
  if (!isHtml(value))
    invalidArgument(
      name,
      value,
      allowArtifact
        ? 'an HTML file, HTTP localhost app, or artifact ID'
        : 'an HTML file or HTTP localhost app',
    );
  return path.resolve(value);
}

function openedText(opened: OpenedArtifact) {
  return `Open this private URL in your browser:\n${opened.url}\n\nArtifact: ${opened.artifact}${opened.attempt ? '\nProcessing attempt: ' + opened.attempt : ''}\nSource: ${opened.source.value}\n\n${opened.note}`;
}

function announce(
  opened: OpenedArtifact,
  shouldOpen: boolean,
  waiting: boolean,
) {
  process.stderr.write(
    `${openedText(opened)}\n${waiting ? 'Waiting until the user sends feedback or ends the artifact.\n' : ''}`,
  );
  if (shouldOpen && !opened.viewing) openBrowser(opened.url);
}

export async function wait(
  client: Client,
  input: Input<'wait'>,
  { flags }: Options,
) {
  let result: WaitResult | undefined;
  for await (const frame of await client.wait(input)) {
    if (frame.event === 'opened')
      announce(frame, !frame.ended && !flags.has(noOpen.name), !input.openOnly);
    else result = frame.result;
  }
  ensure(result, 'The wait ended without a result', 'ERROR');
  await output(
    result,
    result.status === 'opened' ? openedText(result) : undefined,
    flags.has(globalOptions.json.name),
  );
}

async function runWait(input: Input<'wait'>, options: Options) {
  const source = sourceArgument(input.source, '<source>', true);
  return wait(
    (await service(options.directory)).client,
    { ...input, source },
    options,
  );
}

function command<K extends Exclude<AgentName, 'wait' | 'status' | 'stop'>>(
  name: K,
): Runner<K> {
  return async (input, { directory }) => {
    const { client } = await service(directory);
    // The selected client method and its input share the same operation name.
    const run = client[name] as unknown as (
      value: Input<K>,
      options: { signal: AbortSignal },
    ) => Promise<Output<K>>;
    await output(
      await run(input, { signal: AbortSignal.timeout(REPLY_TIMEOUT) }),
    );
  };
}

async function status(input: Input<'status'>, { directory }: Options) {
  const connection = await connect(directory);
  const result = connection
    ? await connection.client.status(input, {
        signal: AbortSignal.timeout(REPLY_TIMEOUT),
      })
    : offlineStatus(directory, input);
  if (input.artifact) return output(result);
  const record = readRecord(directory);
  await output({
    version,
    runtime: runtimeName,
    runtimeVersion,
    dataDirectory: directory,
    filesPresent: fs.existsSync(MANIFEST),
    serverRunning: !!connection,
    protocol: connection?.protocol ?? null,
    serverVersion: record?.origin === undefined ? null : record.version,
    ...(!connection && {
      note: 'The server is stopped. Use wait to open a saved artifact.',
    }),
    ...result,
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
  end: command('end'),
  clean: command('clean'),
  query: command('query'),
  report: command('report'),
  respond: command('respond'),
  release: command('release'),
  rebind: (input, options) =>
    command('rebind')(
      {
        ...input,
        source: sourceArgument(
          input.source,
          flagArgument(cliFlagName('rebind', 'source')),
        ),
      },
      options,
    ),
  transfer: command('transfer'),
  stop,
};
