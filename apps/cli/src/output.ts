import { realpath } from 'node:fs/promises';

import { cliFlagName } from '@humagent/contracts/capabilities';
import { rpcErrors } from '@humagent/contracts/errors';
import { errorMessage } from '@humagent/shared';

import { END_OF_OPTIONS, flagArgument, globalOptions } from './options';

const machineOutput = (json: boolean) => json || !process.stdout.isTTY;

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
  code: 'ATTEMPT_CONFLICT' | 'LISTENER_ACTIVE',
  data: unknown,
  directory?: string,
) {
  const parsed = rpcErrors[code].data.safeParse(data);
  if (!parsed.success || directory === undefined) return;
  // The conflict schema restricts each ID to shell-safe identifier characters.
  const { replacement, ...details } = parsed.data;
  const { artifact, attempt } = details;
  const home = [
    flagArgument(globalOptions.home.name),
    shellQuote(await realpath(directory).catch(() => directory)),
  ];
  return {
    ...details,
    transferCommand: recoveryCommand('transfer', artifact, [
      flagArgument(cliFlagName('transfer', 'attempt')),
      attempt,
      flagArgument(cliFlagName('transfer', 'to')),
      replacement,
      ...home,
    ]),
    waitCommand: recoveryCommand('wait', artifact, [
      flagArgument(cliFlagName('wait', 'attempt')),
      replacement,
      ...home,
    ]),
  };
}

/** Print text in a terminal and JSON when the caller requests machine output. */
export async function output(value: unknown, text?: string, json = false) {
  const line =
    text === undefined || machineOutput(json)
      ? JSON.stringify(value, null, 2)
      : text;
  await new Promise<void>((resolve) =>
    process.stdout.write(line + '\n', () => resolve()),
  );
}
export async function outputError(
  error: unknown,
  json: boolean,
  directory?: string,
) {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'ERROR';
  const message = errorMessage(error);
  const data =
    error instanceof Error && 'data' in error ? error.data : undefined;
  const conflict = code === 'ATTEMPT_CONFLICT' || code === 'LISTENER_ACTIVE';
  const recovery = conflict
    ? await conflictDetails(code, data, directory)
    : undefined;
  const details = conflict
    ? recovery
    : data && typeof data === 'object'
      ? data
      : undefined;
  if (machineOutput(json)) {
    await output({ error: { ...details, code, message } });
    return;
  }
  process.stderr.write(`Humagent: ${code}. ${message}
`);
  if (recovery)
    process.stderr.write(`Transfer: ${recovery.transferCommand}
Then wait: ${recovery.waitCommand}
`);
}
