import fs from 'node:fs';
import path from 'node:path';

import {
  type ArtifactReadError,
  errorMessage,
} from '@humagent/contracts/values';
import { OperationError } from '@humagent/core/errors';
import type { ArtifactStorage } from '@humagent/core/ports';
import type { Artifact } from '@humagent/core/session';
import { ensure } from '@humagent/server/validation';

import { writeJson } from '#local/storage';

import { FORMAT, readArtifact } from './record';

const artifactId = /^[\w-]{1,200}$/;
const artifactDirectory = (home: string) => path.join(home, 'artifacts');
const artifactFile = (directory: string, id: string) =>
  path.join(directory, id + '.json');

function read(file: string, id: string) {
  try {
    ensure(artifactId.test(id), 'Invalid artifact filename');
    ensure(fs.lstatSync(file).isFile(), 'Expected an artifact file');
    return {
      artifact: readArtifact(JSON.parse(fs.readFileSync(file, 'utf8')), id),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    return { error: { id, path: file, reason: errorMessage(error) } };
  }
}

function load(directory: string, id: string) {
  ensure(artifactId.test(id), 'Invalid artifact ID');
  const result = read(artifactFile(directory, id), id);
  if (result?.error) {
    const { path, reason } = result.error;
    throw new OperationError(
      'CORRUPT_ARTIFACT',
      `Cannot read artifact ${path}. Move the file aside. ${reason}`,
      { artifact: id, path, reason },
    );
  }
  return result?.artifact;
}

function scan(directory: string) {
  const artifacts: Artifact[] = [];
  const errors: ArtifactReadError[] = [];
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith('.json')) continue;
    const result = read(
      path.join(directory, name),
      path.basename(name, '.json'),
    );
    if (result?.artifact) artifacts.push(result.artifact);
    if (result?.error) errors.push(result.error);
  }
  return { artifacts, errors };
}

export function artifactReader(
  home: string,
): Pick<ArtifactStorage, 'load' | 'scan'> {
  const directory = artifactDirectory(home);
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry)
    return {
      load: () => undefined,
      scan: () => ({ artifacts: [], errors: [] }),
    };
  ensure(entry.isDirectory(), 'Expected a private artifact directory');
  return {
    load: (id) => load(directory, id),
    scan: () => scan(directory),
  };
}

export function openStore(home: string): ArtifactStorage {
  const directory = artifactDirectory(home);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const reader = artifactReader(home);
  return {
    ...reader,
    save(artifact) {
      // Validate an existing record before replacing it.
      reader.load(artifact.id);
      writeJson(artifactFile(directory, artifact.id), {
        format: FORMAT,
        artifact,
      });
    },
    remove(id) {
      if (reader.load(id)) fs.rmSync(artifactFile(directory, id));
    },
  };
}
