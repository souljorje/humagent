/** The record of the server that owns a state directory. The client finds the server through it. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ensure } from '@/shared/validate';

import { writeJson } from './storage';

export interface ServerRecord {
  pid: number;
  origin: string;
  token: string;
  version?: string;
}
const recordFile = (directory: string) => path.join(directory, 'server.json');

export function readRecord(directory: string): ServerRecord | null {
  return readRecordFile(recordFile(directory));
}

function readRecordFile(file: string): ServerRecord | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
/** What a server holds while it owns a state directory. */
export interface Claim {
  publish(server: Omit<ServerRecord, 'pid'>): void;
  release(): void;
}

function processExists(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

/** Stop the process identified by the health check if it still owns the record. */
export async function stopLegacyServer(
  directory: string,
  record: ServerRecord,
) {
  const { pid, origin, token, version } = record;
  if (!processExists(pid)) return;
  const current = readRecord(directory);
  ensure(
    current?.pid === pid &&
      current.origin === origin &&
      current.token === token &&
      current.version === version,
    'The server record changed during stop. Run humagent stop again.',
  );
  try {
    process.kill(pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    throw error;
  }
  const deadline = performance.now() + 5000;
  while (processExists(pid)) {
    ensure(performance.now() < deadline, 'The older server did not stop.');
    await delay(100);
  }
}

/** Return a PID only when the record names a process that has exited. */
function deadOwner(file: string) {
  const pid = readRecordFile(file)?.pid;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
  try {
    if (!processExists(pid)) return pid;
  } catch {
    // A process we cannot check may still own the directory.
  }
}

/** Link a complete record into place only if the name is still free. */
function claimFile(record: string, candidate: string) {
  try {
    fs.linkSync(candidate, record);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  }
}

/** Keep each dead recovery claim in place until the server record is replaced. */
function recoverClaim(record: string, candidate: string) {
  const message = 'Another server owns this state directory';
  const stale = deadOwner(record);
  ensure(stale, message, 'SERVER_ACTIVE', 409);
  const recovery = record + '.recovery';
  const previous: string[] = [];
  let claim = recovery;
  while (!claimFile(claim, candidate)) {
    ensure(deadOwner(claim), message, 'SERVER_ACTIVE', 409);
    previous.push(claim);
    claim = recovery + '.' + previous.length;
  }
  try {
    ensure(deadOwner(record) === stale, message, 'SERVER_ACTIVE', 409);
    fs.renameSync(candidate, record);
    for (const abandoned of previous.reverse())
      fs.rmSync(abandoned, { force: true });
  } finally {
    fs.rmSync(claim, { force: true });
  }
}

/**
 * Claim a state directory before the store opens.
 * Publish the control address after the listener starts.
 */
export function claimDirectory(directory: string): Claim {
  const record = recordFile(directory);
  const candidate = `${record}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(candidate, JSON.stringify({ pid: process.pid }), {
      flag: 'wx',
      mode: 0o600,
    });
    if (!claimFile(record, candidate)) recoverClaim(record, candidate);
  } finally {
    fs.rmSync(candidate, { force: true });
  }
  return {
    publish: (server) => writeJson(record, { pid: process.pid, ...server }),
    release: () => fs.rmSync(record, { force: true }),
  };
}
