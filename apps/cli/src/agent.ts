import fs from 'node:fs';
import path from 'node:path';

import {
  type AgentInput,
  type AgentName,
  type AgentResult,
} from '@humagent/contracts/capabilities';
import type { OpenedArtifact, WaitResult } from '@humagent/contracts/wire';
import type { Client } from '@humagent/rpc-client/agent';
import { safe } from '@humagent/rpc-client/result';
import { MANIFEST } from '@humagent/runtime/assets';
import { connect, offlineStatus } from '@humagent/runtime/control-client';
import { readRecord, waitForUnlock } from '@humagent/runtime/runtime-discovery';
import { isHtml, isUrl, requireAppUrl } from '@humagent/runtime/sources';
import {
  runtimeName,
  runtimeVersion,
  version,
} from '@humagent/runtime/version';
import { errorMessage, isArtifactId } from '@humagent/shared';

import { openBrowser } from './browser';
import { ensure } from './errors';
import {
  flagArgument,
  globalOptions,
  invalidArgument,
  noOpen,
  type Options,
} from './options';
import { output, outputWaitConflict } from './output';
import { cliFlagName } from './presentation';
import { service } from './service';

type Runner<K extends AgentName> = (
  input: AgentInput<K>,
  options: Options,
) => Promise<void>;

const REPLY_TIMEOUT = 65000;

function sourceArgument(value: string, name: string, allowArtifact = false) {
  if (allowArtifact && isArtifactId(value)) return value;
  if (isUrl(value)) {
    try {
      requireAppUrl(value);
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
  return `Open this private URL in your browser:\n${opened.url}\n\nArtifact: ${opened.artifact}${opened.claim ? '\nAgent claim: ' + opened.claim : ''}\nSource: ${opened.source.value}\n\n${opened.note}`;
}

function announce(
  opened: OpenedArtifact,
  shouldOpen: boolean,
  waiting: boolean,
) {
  process.stderr.write(
    `${openedText(opened)}\n${waiting ? 'Waiting for feedback.\n' : ''}`,
  );
  if (shouldOpen && !opened.viewing) openBrowser(opened.url);
}

export async function wait(
  client: Client,
  input: AgentInput<'wait'>,
  { directory, flags }: Options,
) {
  const request = await safe(client.wait(input));
  if (!request.isSuccess) {
    const error = request.definedError;
    if (error?.code !== 'CLAIM_CONFLICT' && error?.code !== 'LISTENER_ACTIVE')
      throw request.error;
    await outputWaitConflict(
      error,
      directory,
      flags.has(globalOptions.json.name),
    );
    process.exitCode = 1;
    return;
  }
  let result: WaitResult | undefined;
  for await (const frame of request.data) {
    if (frame.event === 'opened')
      announce(frame, !flags.has(noOpen.name), !input.openOnly);
    else result = frame.result;
  }
  ensure(result, 'The wait returned no result', 'ERROR');
  await output(
    result,
    result.status === 'opened' ? openedText(result) : undefined,
    flags.has(globalOptions.json.name),
  );
}

async function runWait(input: AgentInput<'wait'>, options: Options) {
  const source = sourceArgument(input.source, '<source>', true);
  return wait(
    (await service(options.directory)).client,
    { ...input, source },
    options,
  );
}

async function status(
  input: AgentInput<'status'>,
  { directory, flags }: Options,
) {
  const connection = await connect(directory);
  const result = connection
    ? await connection.client.status(input, {
        signal: AbortSignal.timeout(REPLY_TIMEOUT),
      })
    : offlineStatus(directory, input);
  if (input.artifact) return output(result);
  const record = readRecord(directory);
  const summary = {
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
  };
  await output(
    result,
    JSON.stringify(summary, null, 2),
    flags.has(globalOptions.json.name),
  );
}

async function stop(_: AgentInput<'stop'>, { directory }: Options) {
  const connection = await connect(directory);
  if (!connection) return output({ stopped: true, alreadyStopped: true });
  const result = await connection.client.stop(
    {},
    { signal: AbortSignal.timeout(5000) },
  );
  await waitForUnlock(directory, connection.record.pid);
  await output(result);
}

type AgentCalls = {
  [K in AgentName]: (
    input: AgentInput<K>,
    options?: Parameters<Client['status']>[1],
  ) => Promise<AgentResult<K>>;
};

async function runRemote<K extends AgentName>(
  name: K,
  input: AgentInput<K>,
  { directory }: Options,
) {
  const { client }: { client: AgentCalls } = await service(directory);
  await output(
    await client[name](input, { signal: AbortSignal.timeout(REPLY_TIMEOUT) }),
  );
}

function rebind(input: AgentInput<'rebind'>, options: Options) {
  const source = sourceArgument(
    input.source,
    flagArgument(cliFlagName('rebind', 'source')),
  );
  return runRemote('rebind', { ...input, source }, options);
}

const localRunners: { [K in AgentName]?: Runner<K> } = {
  wait: runWait,
  status,
  stop,
  rebind,
};

export function runAgent<K extends AgentName>(
  name: K,
  input: AgentInput<K>,
  options: Options,
) {
  const local = localRunners[name];
  return local ? local(input, options) : runRemote(name, input, options);
}
