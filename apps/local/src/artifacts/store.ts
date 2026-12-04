import fs from 'node:fs';
import path from 'node:path';

import {
  ARTIFACT_FORMAT,
  type ArtifactFile,
  type ArtifactReadError,
} from '@humagent/contracts/schemas';
import type { Artifact } from '@humagent/core/artifact';
import { ensure, OperationError } from '@humagent/core/errors';
import type { ArtifactStorage } from '@humagent/core/ports';
import { errorMessage, isArtifactId } from '@humagent/shared';

import { writeJson } from '#local/storage';

import { readArtifact } from './record';

const CHANGED_DURING_READ = 'Artifact file changed during read';
const EXPECTED_DIRECTORY = 'Expected a private artifact directory';
const INVALID_ARTIFACT_ID = 'Invalid artifact ID';
const FILE_EXTENSION = '.json';
const artifactDirectory = (home: string) => path.join(home, 'artifacts');
const artifactFile = (directory: string, id: string) =>
  path.join(directory, id + FILE_EXTENSION);

type ReadResult =
  | { readonly artifact: Artifact; readonly error?: never }
  | { readonly artifact?: never; readonly error: ArtifactReadError };

interface CachedRead {
  readonly stat: fs.BigIntStats;
  readonly result: ReadResult;
}

interface Reader {
  readonly directory: string;
  readonly cache: Map<string, CachedRead>;
}

function fileStat(file: string) {
  return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
}

function sameStat(a: fs.BigIntStats, b: fs.BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function hasDirectory({ directory, cache }: Reader) {
  const entry = fileStat(directory);
  if (!entry) {
    cache.clear();
    return false;
  }
  ensure(entry.isDirectory(), EXPECTED_DIRECTORY);
  return true;
}

function readError(id: string, file: string, error: unknown): ReadResult {
  return { error: { id, path: file, reason: errorMessage(error) } };
}

function parse(id: string, file: string, json: string): ReadResult {
  try {
    return { artifact: readArtifact(JSON.parse(json), id) };
  } catch (error) {
    return readError(id, file, error);
  }
}

function read({ directory, cache }: Reader, id: string) {
  const file = artifactFile(directory, id);
  try {
    ensure(isArtifactId(id), 'Invalid artifact filename');
    const stat = fileStat(file);
    const cached = cache.get(id);
    if (stat && cached && sameStat(stat, cached.stat)) return cached.result;
    cache.delete(id);
    if (!stat) return;
    ensure(stat.isFile(), 'Expected an artifact file');
    const fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    try {
      ensure(
        sameStat(stat, fs.fstatSync(fd, { bigint: true })),
        CHANGED_DURING_READ,
      );
      const json = fs.readFileSync(fd, 'utf8');
      const latest = fileStat(file);
      if (!latest) return;
      ensure(sameStat(stat, latest), CHANGED_DURING_READ);
      const result = parse(id, file, json);
      cache.set(id, { stat, result });
      return result;
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    return readError(id, file, error);
  }
}

function unreadable({ id, path, reason }: ArtifactReadError) {
  return new OperationError(
    'CORRUPT_ARTIFACT',
    `Cannot read artifact ${path}. Move the file aside. ${reason}`,
    { artifact: id, path, reason },
  );
}

function load(reader: Reader, id: string) {
  ensure(isArtifactId(id), INVALID_ARTIFACT_ID);
  const result = hasDirectory(reader) ? read(reader, id) : undefined;
  if (result?.error) throw unreadable(result.error);
  return result?.artifact;
}

function scan(reader: Reader) {
  const artifacts: Artifact[] = [];
  const errors: ArtifactReadError[] = [];
  if (!hasDirectory(reader)) return { artifacts, errors };
  const names = new Set(fs.readdirSync(reader.directory));
  for (const id of reader.cache.keys())
    if (!names.has(id + FILE_EXTENSION)) reader.cache.delete(id);
  for (const name of names) {
    if (!name.endsWith(FILE_EXTENSION)) continue;
    const result = read(reader, name.slice(0, -FILE_EXTENSION.length));
    if (result?.artifact) artifacts.push(result.artifact);
    if (result?.error) errors.push(result.error);
  }
  return { artifacts, errors };
}

function changed(id: string, file: string) {
  const reason = 'Artifact file changed before write';
  return new OperationError(
    'CORRUPT_ARTIFACT',
    `${reason}. Read its current state and retry.`,
    {
      artifact: id,
      path: file,
      reason,
    },
  );
}

function checkCurrent(reader: Reader, id: string, previous?: Artifact) {
  const file = artifactFile(reader.directory, id);
  const stat = hasDirectory(reader) ? fileStat(file) : undefined;
  const cached = reader.cache.get(id);
  if (stat && cached && sameStat(stat, cached.stat)) {
    if (cached.result.error) throw unreadable(cached.result.error);
    if (cached.result.artifact === previous) return true;
  } else reader.cache.delete(id);
  if (stat) throw changed(id, file);
  return false;
}

export function artifactReader(
  home: string,
): Pick<ArtifactStorage, 'load' | 'scan'> {
  const reader: Reader = {
    directory: artifactDirectory(home),
    cache: new Map(),
  };
  return {
    load: (id) => load(reader, id),
    scan: () => scan(reader),
  };
}

function save(reader: Reader, artifact: Artifact, previous?: Artifact) {
  const { id } = artifact;
  ensure(isArtifactId(id), INVALID_ARTIFACT_ID);
  ensure(hasDirectory(reader), EXPECTED_DIRECTORY);
  const file = artifactFile(reader.directory, id);
  const stat = writeJson(
    file,
    { format: ARTIFACT_FORMAT, artifact } satisfies ArtifactFile,
    () => {
      if (!checkCurrent(reader, id, previous) && previous)
        throw changed(id, file);
    },
  );
  reader.cache.set(id, { stat, result: { artifact } });
}

function remove(reader: Reader, artifact: Artifact) {
  const { id } = artifact;
  ensure(isArtifactId(id), INVALID_ARTIFACT_ID);
  if (checkCurrent(reader, id, artifact))
    fs.rmSync(artifactFile(reader.directory, id));
  reader.cache.delete(id);
}

export function openStore(home: string): ArtifactStorage {
  const directory = artifactDirectory(home);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const reader: Reader = { directory, cache: new Map() };
  hasDirectory(reader);
  return {
    load: (id) => load(reader, id),
    scan: () => scan(reader),
    save: (artifact, previous) => save(reader, artifact, previous),
    remove: (artifact) => remove(reader, artifact),
  };
}
