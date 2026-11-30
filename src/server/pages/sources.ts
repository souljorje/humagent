/** What the human gives feedback on: an HTML file or a localhost app. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { localUrl } from '@/server/validate';
import type { Source } from '@/shared/feedback';
import { ensure, Failure } from '@/shared/validate';

import { digest } from './documents';
import { fetchDocument } from './upstream';

/** Classify filesystem errors while opening a source or checking its revision. */
export function sourceFileError(error: unknown): never {
  switch ((error as NodeJS.ErrnoException)?.code) {
    case 'ENOENT':
    case 'ENOTDIR':
      throw new Failure(404, 'NOT_FOUND', 'File not found');
    case 'EPERM':
    case 'EACCES':
      throw new Failure(403, 'FORBIDDEN', 'File access denied');
    case 'EISDIR':
      throw new Failure(400, 'INVALID_INPUT', 'Expected a file');
    case 'ERR_INVALID_ARG_VALUE':
    case 'ELOOP':
    case 'ENAMETOOLONG':
      throw new Failure(400, 'INVALID_PATH', 'Invalid file path');
    default:
      throw error;
  }
}

export async function sourceOf(
  value: string,
  network = false,
): Promise<Source> {
  if (/^https?:/i.test(value)) {
    const url = URL.parse(value);
    ensure(
      url && localUrl(url),
      'Only explicit HTTP localhost/127.0.0.1 sources are supported',
    );
    url.hostname = '127.0.0.1';
    url.hash = '';
    return { kind: 'url', value: url.href, network: true };
  }
  const canonical = await fs
    .realpath(path.resolve(value))
    .catch(sourceFileError);
  ensure(
    /\.html?$/i.test(canonical),
    'Humagent opens HTML files or localhost apps. Markdown rendering is not implemented.',
  );
  return {
    kind: 'file',
    value: canonical,
    root: path.dirname(canonical),
    network,
  };
}
export async function sourceRevision(source: Source) {
  return digest(
    source.kind === 'file'
      ? await fs.readFile(source.value).catch(sourceFileError)
      : await fetchDocument(new URL(source.value)),
  );
}
