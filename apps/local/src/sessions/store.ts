import fs from 'node:fs';
import path from 'node:path';

import type { SessionReadError } from '@humagent/contracts/values';
import type { Session } from '@humagent/core/session';
import { ensure } from '@humagent/server/validation';

import { writeJson } from '#local/storage';

import { FORMAT, readSession } from './record';

const ALPHABET = /^[\w-]+$/;

export interface Store {
  readonly directory: string;
  readonly sessions: Map<string, Session>;
  readonly errors: SessionReadError[];
}

const sessionFile = (store: Store, id: string) =>
  path.join(store.directory, id + '.json');

export function openStore(home: string): Store {
  const directory = path.join(home, 'sessions');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  ensure(
    fs.lstatSync(directory).isDirectory(),
    'Expected a private sessions directory',
  );
  const store: Store = { directory, sessions: new Map(), errors: [] };
  for (const file of fs.readdirSync(directory)) {
    const id = path.basename(file, '.json');
    if (!file.endsWith('.json') || !ALPHABET.test(id)) continue;
    const name = sessionFile(store, id);
    let session: Session;
    try {
      const stat = fs.lstatSync(name);
      ensure(stat.isFile(), 'Expected a session file');
      session = readSession(JSON.parse(fs.readFileSync(name, 'utf8')), id);
    } catch {
      store.errors.push({
        id,
        message: 'Stored session is unreadable or unsupported.',
      });
      continue;
    }
    store.sessions.set(id, session);
  }
  return store;
}

export function commit(store: Store, session: Session | null, id: string) {
  const file = sessionFile(store, id);
  if (session) {
    writeJson(file, { format: FORMAT, session });
    store.sessions.set(id, session);
  } else {
    fs.rmSync(file);
    store.sessions.delete(id);
  }
}
