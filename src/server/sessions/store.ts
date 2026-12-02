import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { writeJson } from '@/server/storage';
import {
  apply,
  createSession,
  isIdleExpired,
  type Session,
  type SessionErrorCode,
  type Write,
} from '@/session';
import { ensure, Failure } from '@/shared/validate';

import { FORMAT, readSession } from './record';

type Source = Session['source'];

const ALPHABET = /^[\w-]+$/;
const MODEL_STATUS: Record<SessionErrorCode, number> = {
  DISCARD_REQUIRED: 409,
  DRAFT_NOT_FOUND: 404,
  EMPTY_SEND: 400,
  ENDED: 410,
  FORBIDDEN: 403,
  INVALID_INPUT: 400,
  INVALID_SELECTION: 400,
  SESSION_FULL: 413,
  STALE_DRAFT: 409,
  STALE_RECEIPT: 409,
};

export interface Store {
  readonly directory: string;
  readonly sessions: Map<string, Session>;
  readonly errors: { id: string; message: string }[];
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
    if (isIdleExpired(session, Date.now())) fs.rmSync(name);
    else store.sessions.set(id, session);
  }
  return store;
}

export function getSession(store: Store, id: string) {
  const failure = store.errors.find((entry) => entry.id === id);
  ensure(!failure, failure?.message ?? '', 'CORRUPT_SESSION', 500);
  const session = store.sessions.get(id);
  ensure(session, 'Session not found', 'NOT_FOUND', 404);
  return session;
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

export function openSession(
  store: Store,
  source: Source,
  recoverEnded: boolean,
) {
  const matches = Array.from(store.sessions.values()).filter(
    ({ source: saved }) =>
      saved.kind === source.kind &&
      saved.value === source.value &&
      saved.network === source.network,
  );
  const existing =
    matches.find(({ ended }) => !ended) ??
    (recoverEnded
      ? matches.find(({ ended, feedback }) => ended && feedback.length)
      : undefined);
  if (existing) return existing;
  const session = createSession({
    id: randomUUID(),
    title: path.basename(source.value),
    source,
    sessionKey: randomBytes(32).toString('hex'),
    createdAt: Date.now(),
  });
  commit(store, session, session.id);
  return session;
}

/** Apply and store one write. The runtime removes a session when the result is null. */
export function write(store: Store, session: Session, input: Write) {
  const result = apply(session, input);
  if (!result.ok)
    throw new Failure(MODEL_STATUS[result.code], result.code, result.message);
  if (result.session && result.session !== session)
    commit(store, result.session, session.id);
  return result;
}
