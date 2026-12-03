import fs from 'node:fs';
import path from 'node:path';

import {
  errorMessage,
  type SessionReadError,
} from '@humagent/contracts/values';
import { OperationError } from '@humagent/core/errors';
import type { ArtifactStorage } from '@humagent/core/ports';
import type { Artifact } from '@humagent/core/session';
import { ensure } from '@humagent/server/validation';

import { writeJson } from '#local/storage';

import { FORMAT, readArtifact } from './record';

const ALPHABET = /^[\w-]+$/;

function artifactFile(directory: string, id: string) {
  ensure(ALPHABET.test(id), 'Invalid artifact ID');
  return path.join(directory, id + '.json');
}

function load(directory: string, id: string) {
  const file = artifactFile(directory, id);
  try {
    ensure(fs.lstatSync(file).isFile(), 'Expected an artifact file');
    return readArtifact(JSON.parse(fs.readFileSync(file, 'utf8')), id);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new OperationError(
      'CORRUPT_ARTIFACT',
      `Artifact ${id}: ${errorMessage(error)}`,
    );
  }
}

function scan(directory: string) {
  const artifacts: Artifact[] = [];
  const errors: SessionReadError[] = [];
  for (const file of fs.readdirSync(directory)) {
    const id = path.basename(file, '.json');
    if (!file.endsWith('.json') || !ALPHABET.test(id)) continue;
    try {
      const artifact = load(directory, id);
      if (artifact) artifacts.push(artifact);
    } catch (error) {
      errors.push({ id, message: errorMessage(error) });
    }
  }
  return { artifacts, errors };
}

export function openStore(home: string): ArtifactStorage {
  const directory = path.join(home, 'sessions');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  ensure(
    fs.lstatSync(directory).isDirectory(),
    'Expected a private artifact directory',
  );
  return {
    load: (id) => load(directory, id),
    scan: () => scan(directory),
    save(artifact) {
      // Validate an existing record before replacing it.
      load(directory, artifact.id);
      writeJson(artifactFile(directory, artifact.id), {
        format: FORMAT,
        artifact,
      });
    },
    remove(id) {
      if (load(directory, id)) fs.rmSync(artifactFile(directory, id));
    },
  };
}
