/** The record of the server that owns a state directory. The client finds the server through it. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import * as z from 'zod/mini';

import { ensure } from '@/shared/validate';

import { writeJson } from './storage';

const pid = z.int().check(z.positive());
const claimRecord = z.strictObject({ pid });
const serverRecord = z.object({
  pid,
  origin: z.string().check(z.regex(/^http:\/\/127\.0\.0\.1:[0-9]+$/)),
  token: z.string().check(z.minLength(1)),
  version: z.optional(z.string()),
});
const record = z.union([serverRecord, claimRecord]);

export type ServerRecord = z.infer<typeof serverRecord>;
type DirectoryRecord =
  ServerRecord | (z.infer<typeof claimRecord> & { origin?: never });
const recordFile = (directory: string) => path.join(directory, 'server.json');

export function readRecord(directory: string) {
  return readRecordFile(recordFile(directory));
}

function readRecordFile(file: string): DirectoryRecord | null {
  try {
    const parsed = record.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : null;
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
    current?.origin === origin &&
      current.pid === pid &&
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
  await waitWhile(() => processExists(pid), 'The older server did not stop.');
}

/** Check every 50 ms while `condition` holds, for at most 5 s. */
async function waitWhile(condition: () => boolean, message: string) {
  const deadline = performance.now() + 5000;
  while (condition()) {
    ensure(performance.now() < deadline, message);
    await delay(50);
  }
}

/**
 * Wait until a stopping server has released the state directory.
 * Its reply to `stop` comes before it closes, so a server started at once would find the directory taken.
 */
export async function waitForRelease(directory: string, pid: number) {
  await waitWhile(
    () => readRecord(directory)?.pid === pid && processExists(pid),
    'The server did not stop.',
  );
}

/** Return a PID only when the record names a process that has exited. */
function deadOwner(file: string) {
  const pid = readRecordFile(file)?.pid;
  if (pid === undefined) return;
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
