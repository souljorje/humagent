import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { PROTOCOL_VERSION } from '@humagent/contracts/wire';
import { connect } from '@humagent/runtime/control-client';
import { completedRetentionMs } from '@humagent/runtime/settings';
import { version } from '@humagent/runtime/version';
import { ensure } from '@humagent/shared';

import { flagArgument, globalOptions, SERVER_COMMAND } from './options';

/** Check every 100 ms until `check` returns a value, at most `attempts` times. */
async function poll<T>(check: () => Promise<T | null>, attempts: number) {
  for (let n = 0; n < attempts; n++) {
    await delay(100);
    const value = await check();
    if (value) return value;
  }
  return null;
}
async function startServer(directory: string) {
  completedRetentionMs();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const logFile = path.join(directory, 'server.log');
  const log = fs.openSync(logFile, 'a', 0o600);
  // Keep the selected runtime for the detached server, including bunx --bun.
  const child = spawn(
    process.execPath,
    [
      process.argv[1]!,
      SERVER_COMMAND,
      flagArgument(globalOptions.home.name),
      directory,
      flagArgument(globalOptions.json.name),
    ],
    {
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
    },
  );
  child.on('error', () => {});
  child.unref();
  fs.closeSync(log);
  const started = await poll(() => connect(directory), 80);
  ensure(
    started,
    `Could not start the server. Read ${logFile}.`,
    'SERVER_START_FAILED',
  );
  return started;
}

/** Return a client of this directory's server. Start the server when none runs. */
export async function service(directory: string) {
  const connection =
    (await connect(directory)) ?? (await startServer(directory));
  const protocolMatches = connection.protocol === PROTOCOL_VERSION;
  const recovery = protocolMatches
    ? 'The server uses a different package version. Run humagent stop with the same data directory.'
    : `The server uses a different protocol. Terminate the server process with PID ${connection.record.pid}.`;
  ensure(
    protocolMatches && connection.version === version,
    `${recovery} Run this command again.`,
    'PROTOCOL_MISMATCH',
  );
  return connection;
}
