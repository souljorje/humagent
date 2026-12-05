import fs from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import type { Artifact } from '@humagent/core/artifact';
import { ensure, OperationError } from '@humagent/core/errors';
import type { SourceTarget } from '@humagent/core/ports';

import { appTarget } from '#runtime/app-url';
import type { Fallback } from '#runtime/http/listener';

export { requireAppUrl } from '#runtime/app-url';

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
      throw new OperationError('NOT_FOUND', 'File not found');
    case 'EPERM':
    case 'EACCES':
      throw new OperationError('FORBIDDEN', 'File access denied');
    case 'EISDIR':
      throw new OperationError('INVALID_INPUT', 'Expected a file');
    case 'ERR_INVALID_ARG_VALUE':
    case 'ELOOP':
    case 'ENAMETOOLONG':
      throw new OperationError('INVALID_PATH', 'Invalid file path');
    default:
      throw error;
  }
}

export function isWithinDirectory(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

export function requireSourceRoot(file: string, directory: string) {
  ensure(path.isAbsolute(file) && isHtml(file), 'Specify an HTML file');
  const root = path.dirname(path.resolve(file));
  ensure(
    !path.basename(file).startsWith('.') &&
      !isWithinDirectory(root, directory) &&
      (!isWithinDirectory(directory, root) ||
        isWithinDirectory(path.join(directory, 'demos'), root)),
    'Use a public source directory outside Humagent private state',
    'FORBIDDEN',
  );
  return root;
}

async function fileSourceOf(
  value: string,
  directory: string,
  network = false,
): Promise<Artifact['source']> {
  ensure(isHtml(value), 'Specify an HTML file or a localhost app');
  const canonical = await fs.realpath(value).catch(sourceFileError);
  requireSourceRoot(canonical, directory);
  const stat = await fs.stat(canonical).catch(sourceFileError);
  ensure(stat.isFile(), 'Expected an HTML file');
  return { kind: 'file', value: canonical, network };
}

function sourceBinding(source: Artifact['source']) {
  return { source, title: path.basename(source.value) || source.value };
}

export function resolveSource(
  directory: string,
  input: string,
  network?: boolean,
): SourceTarget {
  if (isUrl(input)) {
    const { source: value, entry, host } = appTarget(input);
    const identity = { kind: 'url' as const, value };
    return {
      identity,
      entry,
      bind: async () => sourceBinding({ ...identity, host, network: true }),
    };
  }
  const value = path.resolve(input);
  return {
    identity: { kind: 'file', value },
    bind: async () =>
      sourceBinding(await fileSourceOf(value, directory, network)),
  };
}
