/** The record of the server that owns a state directory. The client finds the server through it. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  type DirectoryRecord,
  directoryRecord,
  type ServerRecord,
} from '@humagent/contracts/local';
import { ensure } from '@humagent/core/errors';

import { writeJson } from './storage';

const recordFile = (directory: string) => path.join(directory, 'server.json');

export function readRecord(directory: string) {
  return readRecordFile(recordFile(directory));
}

function readRecordFile(file: string): DirectoryRecord | null {
  try {
    const parsed = directoryRecord.safeParse(
      JSON.parse(fs.readFileSync(file, 'utf8')),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
/** The runtime's hold on its private data directory. */
export interface DirectoryLock {
  writeRecord(server: Omit<ServerRecord, 'pid'>): void;
  unlock(): void;
}

function isProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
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
 * Wait for the runtime to unlock its data directory.
 * The Stop result can arrive before the runtime unlocks the directory.
 */
export async function waitForUnlock(directory: string, pid: number) {
  await waitWhile(
    () => readRecord(directory)?.pid === pid && isProcessAlive(pid),
    'The server did not stop.',
  );
}

/** Return a PID only when the record names a process that has exited. */
function findExitedLockPid(file: string) {
  const pid = readRecordFile(file)?.pid;
  if (pid === undefined) return;
  try {
    if (!isProcessAlive(pid)) return pid;
  } catch {
    // A process we cannot check may still own the directory.
  }
}

/** Link a complete record into place only if the name is still free. */
function linkLockFile(record: string, candidate: string) {
  try {
    fs.linkSync(candidate, record);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  }
}

/** Keep each stale recovery lock until the runtime replaces the discovery record. */
function recoverLock(record: string, candidate: string) {
  const message = 'Another server owns this state directory';
  const stale = findExitedLockPid(record);
  ensure(stale, message, 'SERVER_ACTIVE');
  const recovery = record + '.recovery';
  const previous: string[] = [];
  let lock = recovery;
  while (!linkLockFile(lock, candidate)) {
    ensure(findExitedLockPid(lock), message, 'SERVER_ACTIVE');
    previous.push(lock);
    lock = recovery + '.' + previous.length;
  }
  try {
    ensure(findExitedLockPid(record) === stale, message, 'SERVER_ACTIVE');
    fs.renameSync(candidate, record);
    for (const abandoned of previous.reverse())
      fs.rmSync(abandoned, { force: true });
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/**
 * Lock the data directory before the store opens.
 * Write the discovery record after the listener starts.
 */
export function lockDirectory(directory: string): DirectoryLock {
  const record = recordFile(directory);
  const candidate = `${record}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(candidate, JSON.stringify({ pid: process.pid }), {
      flag: 'wx',
      mode: 0o600,
    });
    if (!linkLockFile(record, candidate)) recoverLock(record, candidate);
  } finally {
    fs.rmSync(candidate, { force: true });
  }
  return {
    writeRecord: (server) => writeJson(record, { pid: process.pid, ...server }),
    unlock: () => fs.rmSync(record, { force: true }),
  };
}
