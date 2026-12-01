import fs from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import { isReserved, parsePath } from '@/server/bridge/access';
import type { Fallback } from '@/server/listener';
import type { Session } from '@/session';
import { ensure, Failure } from '@/shared/validate';

export interface PageSource {
  readonly entryPath: string;
  readonly fallback: Fallback;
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

const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?=[/?#]|$)/i;

export function appUrl(value: string): URL {
  const authority = LOOPBACK.exec(value)?.[0];
  const url = URL.parse(value);
  ensure(
    authority &&
      url &&
      !Array.from(value).some((char) => char < ' ' || char === '\x7f'),
    'Specify an HTTP localhost or 127.0.0.1 address without credentials',
  );
  const route = value.slice(authority.length).split('#')[0]!;
  checkEntryPath(route.startsWith('/') ? route : '/' + route);
  url.hostname = '127.0.0.1';
  url.hash = '';
  return url;
}

/** Check a path that the app proxy may open. The fixed host and port confine it. */
export function checkEntryPath(route: string) {
  const { decoded } = parsePath(route);
  ensure(!isReserved(decoded), 'This path is reserved', 'FORBIDDEN', 403);
  return route;
}

/** The path and the query of a URL source. The session opens this entry page. */
export function appEntry(value: string) {
  const url = appUrl(value);
  return url.pathname + url.search;
}

/** The session identity of a URL source is its origin. */
export const appOrigin = (value: string) => appUrl(value).origin + '/';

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

export async function sourceOf(
  value: string,
  directory: string,
  network = false,
): Promise<Session['source']> {
  if (isUrl(value))
    return { kind: 'url', value: appOrigin(value), network: true };
  ensure(isHtml(value), 'Specify an HTML file or a localhost app');
  const canonical = await fs
    .realpath(path.resolve(value))
    .catch(sourceFileError);
  sourceRoot(canonical, directory);
  const stat = await fs.stat(canonical).catch(sourceFileError);
  ensure(stat.isFile(), 'Expected an HTML file');
  return { kind: 'file', value: canonical, network };
}
