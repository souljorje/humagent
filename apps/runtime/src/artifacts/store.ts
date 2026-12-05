import fs from 'node:fs';
import path from 'node:path';

import type { ArtifactReadError } from '@humagent/contracts/agent';
import { ARTIFACT_FORMAT, type ArtifactFile } from '@humagent/contracts/stored';
import {
  type Artifact,
  isSameSource,
  type SourceIdentity,
} from '@humagent/core/artifact';
import { ensure, OperationError } from '@humagent/core/errors';
import type { ArtifactStorage } from '@humagent/core/ports';
import { attempt, isIdentifier } from '@humagent/shared';

import { writeJson } from '#runtime/storage';

import { readArtifact } from './file-format';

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
  readonly sources: Map<string, string>;
}

function fileStat(file: string) {
  return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
}

function isSameFileStat(a: fs.BigIntStats, b: fs.BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function sourceKey({ kind, value }: SourceIdentity) {
  return `${kind}:${value}`;
}

function readDirectoryStat({ directory, cache, sources }: Reader) {
  const entry = fileStat(directory);
  if (!entry) {
    cache.clear();
    sources.clear();
  }
  return entry;
}

function ensureArtifactDirectory(entry: fs.BigIntStats | undefined): void {
  ensure(entry?.isDirectory(), EXPECTED_DIRECTORY);
}

function readError(id: string, file: string, error: Error): ReadResult {
  return { error: { id, path: file, reason: error.message } };
}

function parse(id: string, file: string, json: string): ReadResult {
  const [error, artifact] = attempt(() => readArtifact(JSON.parse(json), id));
  return error ? readError(id, file, error) : { artifact };
}

function readArtifactFile({ cache }: Reader, id: string, file: string) {
  ensure(isIdentifier(id), 'Invalid artifact filename');
  const stat = fileStat(file);
  const cached = cache.get(id);
  if (stat && cached && isSameFileStat(stat, cached.stat)) return cached.result;
  cache.delete(id);
  if (!stat) return;
  ensure(stat.isFile(), 'Expected an artifact file');
  const descriptor = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    ensure(
      isSameFileStat(stat, fs.fstatSync(descriptor, { bigint: true })),
      CHANGED_DURING_READ,
    );
    const json = fs.readFileSync(descriptor, 'utf8');
    const latest = fileStat(file);
    if (!latest) return;
    ensure(isSameFileStat(stat, latest), CHANGED_DURING_READ);
    const result = parse(id, file, json);
    cache.set(id, { stat, result });
    return result;
  } finally {
    fs.closeSync(descriptor);
  }
}

function read(reader: Reader, id: string) {
  const file = artifactFile(reader.directory, id);
  const [error, result] = attempt(() => readArtifactFile(reader, id, file));
  if (!error) return result;
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
  return readError(id, file, error);
}

function unreadable({ id, path, reason }: ArtifactReadError) {
  return new OperationError(
    'CORRUPT_ARTIFACT',
    `Cannot read artifact ${path}. Move the file aside. ${reason}`,
    { artifact: id, path, reason },
  );
}

function load(reader: Reader, id: string) {
  ensure(isIdentifier(id), INVALID_ARTIFACT_ID);
  const entry = readDirectoryStat(reader);
  if (!entry) return;
  ensureArtifactDirectory(entry);
  const result = read(reader, id);
  if (result?.error) throw unreadable(result.error);
  return result?.artifact;
}

function scan(reader: Reader) {
  const artifacts: Artifact[] = [];
  const errors: ArtifactReadError[] = [];
  const entry = readDirectoryStat(reader);
  if (!entry) return { artifacts, errors };
  ensureArtifactDirectory(entry);
  const names = new Set(fs.readdirSync(reader.directory));
  reader.sources.clear();
  for (const id of reader.cache.keys())
    if (!names.has(id + FILE_EXTENSION)) reader.cache.delete(id);
  for (const name of names) {
    if (!name.endsWith(FILE_EXTENSION)) continue;
    const result = read(reader, name.slice(0, -FILE_EXTENSION.length));
    if (result?.artifact) {
      const { id, source } = result.artifact;
      const key = sourceKey(source);
      if (!reader.sources.has(key)) reader.sources.set(key, id);
      artifacts.push(result.artifact);
    }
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

function readArtifactBySource(reader: Reader, identity: SourceIdentity) {
  const key = sourceKey(identity);
  const id = reader.sources.get(key);
  if (id !== undefined) {
    const [error, artifact] = attempt(() => load(reader, id));
    if (
      error &&
      !(error instanceof OperationError && error.code === 'CORRUPT_ARTIFACT')
    )
      throw error;
    if (artifact && isSameSource(artifact.source, identity)) return artifact;
  }
  return scan(reader).artifacts.find(({ source }) =>
    isSameSource(source, identity),
  );
}

function ensureCurrentArtifactVersion(
  reader: Reader,
  id: string,
  expectedVersion: number | undefined,
) {
  const current = load(reader, id);
  if (current?.version !== expectedVersion)
    throw changed(id, artifactFile(reader.directory, id));
}

export function artifactReader(
  home: string,
): Pick<ArtifactStorage, 'load' | 'scan'> {
  const reader: Reader = {
    directory: artifactDirectory(home),
    cache: new Map(),
    sources: new Map(),
  };
  return {
    load: (id) => load(reader, id),
    scan: () => scan(reader),
  };
}

function save(
  reader: Reader,
  artifact: Artifact,
  expectedVersion: number | undefined,
) {
  const { id } = artifact;
  ensure(isIdentifier(id), INVALID_ARTIFACT_ID);
  ensureArtifactDirectory(readDirectoryStat(reader));
  const file = artifactFile(reader.directory, id);
  const stat = writeJson(
    file,
    { format: ARTIFACT_FORMAT, artifact } satisfies ArtifactFile,
    () => ensureCurrentArtifactVersion(reader, id, expectedVersion),
  );
  const previous = reader.cache.get(id)?.result.artifact;
  if (previous && !isSameSource(previous.source, artifact.source)) {
    const key = sourceKey(previous.source);
    if (reader.sources.get(key) === id) reader.sources.delete(key);
  }
  reader.cache.set(id, { stat, result: { artifact } });
  const key = sourceKey(artifact.source);
  if (!reader.sources.has(key)) reader.sources.set(key, id);
}

export function openStore(home: string): ArtifactStorage {
  const directory = artifactDirectory(home);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const reader: Reader = { directory, cache: new Map(), sources: new Map() };
  const entry = readDirectoryStat(reader);
  if (entry) ensureArtifactDirectory(entry);
  return {
    load: (id) => load(reader, id),
    scan: () => scan(reader),
    readArtifactBySource: (identity) => readArtifactBySource(reader, identity),
    save: (artifact, expectedVersion) =>
      save(reader, artifact, expectedVersion),
  };
}
