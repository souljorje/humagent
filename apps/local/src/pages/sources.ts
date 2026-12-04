import fs from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import type { Artifact } from '@humagent/core/artifact';
import { ensure, Failure } from '@humagent/server/validation';

import type { Fallback } from '#local/listener';

export { appUrl } from '#local/app-url';

export interface PageSource {
  readonly entryPath: string;
  readonly fallback: Fallback;
  /** The current revision of a served page. It is `undefined` or rejects if the page is unavailable. */
  revision?(page: string): Promise<string | undefined>;
  upgrade?(
    route: string,
    origin: string,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void;
}

export const isHtml = (file: string) => /\.html?$/i.test(file);
export const isUrl = (value: string) => /^[a-z][a-z\d+.-]*:\/\//i.test(value);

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

export function within(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

export function sourceRoot(file: string, directory: string) {
  ensure(path.isAbsolute(file) && isHtml(file), 'Specify an HTML file');
  const root = path.dirname(path.resolve(file));
  ensure(
    !path.basename(file).startsWith('.') &&
      !within(root, directory) &&
      (!within(directory, root) || within(path.join(directory, 'demos'), root)),
    'Use a public source directory outside Humagent private state',
    'FORBIDDEN',
    403,
  );
  return root;
}

export async function fileSourceOf(
  value: string,
  directory: string,
  network = false,
): Promise<Artifact['source']> {
  ensure(isHtml(value), 'Specify an HTML file or a localhost app');
  const canonical = await fs
    .realpath(path.resolve(value))
    .catch(sourceFileError);
  sourceRoot(canonical, directory);
  const stat = await fs.stat(canonical).catch(sourceFileError);
  ensure(stat.isFile(), 'Expected an HTML file');
  return { kind: 'file', value: canonical, network };
}
