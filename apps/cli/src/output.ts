import { realpath } from 'node:fs/promises';

import { rpcErrors } from '@humagent/contracts/errors';
import type { AgentClient } from '@humagent/rpc-client/agent';
import type { InferClientError } from '@humagent/rpc-client/result';
import { errorMessage } from '@humagent/shared';

import { END_OF_OPTIONS, flagArgument, globalOptions } from './options';
import { cliFlagName } from './presentation';

const isMachineOutput = (json: boolean) => json || !process.stdout.isTTY;

type WaitConflict = Extract<
  InferClientError<AgentClient['wait']>,
  { code: 'CLAIM_CONFLICT' | 'LISTENER_ACTIVE' }
>;

function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function recoveryCommand(
  name: 'transfer' | 'wait',
  artifact: string,
  flags: readonly string[],
) {
  const args = artifact.startsWith('-')
    ? [...flags, END_OF_OPTIONS, artifact]
    : [artifact, ...flags];
  return ['humagent', name, ...args].join(' ');
}

async function conflictDetails(
  { replacement, ...details }: WaitConflict['data'],
  directory: string,
) {
  // The conflict schema restricts each ID to shell-safe identifier characters.
  const { artifact, claim } = details;
  const home = [
    flagArgument(globalOptions.home.name),
    shellQuote(await realpath(directory).catch(() => directory)),
  ];
  return {
    ...details,
    transferCommand: recoveryCommand('transfer', artifact, [
      flagArgument(cliFlagName('transfer', 'claim')),
      claim,
      flagArgument(cliFlagName('transfer', 'to')),
      replacement,
      ...home,
    ]),
    waitCommand: recoveryCommand('wait', artifact, [
      flagArgument(cliFlagName('wait', 'claim')),
      replacement,
      ...home,
    ]),
  };
}

/** Print text in a terminal and JSON when the caller requests machine output. */
export async function output(value: unknown, text?: string, json = false) {
  const line =
    text === undefined || isMachineOutput(json)
      ? JSON.stringify(value, null, 2)
      : text;
  await new Promise<void>((resolve) =>
    process.stdout.write(line + '\n', () => resolve()),
  );
}
async function printFailure(
  code: string,
  message: string,
  json: boolean,
  details?: object,
  recovery?: Awaited<ReturnType<typeof conflictDetails>>,
) {
  if (isMachineOutput(json)) {
    await output({ error: { ...details, ...recovery, code, message } });
    return;
  }
  process.stderr.write(`Humagent: ${code}. ${message}
`);
  if (recovery)
    process.stderr.write(`Transfer: ${recovery.transferCommand}
Then wait: ${recovery.waitCommand}
`);
}

export function outputError(error: unknown, json: boolean) {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'ERROR';
  const data =
    error instanceof Error && 'data' in error ? error.data : undefined;
  return printFailure(
    code,
    errorMessage(error),
    json,
    data && typeof data === 'object' ? data : undefined,
  );
}

export async function outputWaitConflict(
  error: WaitConflict,
  directory: string,
  json: boolean,
) {
  const parsed = rpcErrors[error.code].data.safeParse(error.data);
  const recovery = parsed.success
    ? await conflictDetails(parsed.data, directory)
    : undefined;
  await printFailure(error.code, error.message, json, undefined, recovery);
}
