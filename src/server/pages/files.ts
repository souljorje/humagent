/** Read-only serving of an HTML source and the assets beside it. */
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

import { demoSource, type DocumentAssets, noStore } from '@/server/assets';
import { checkSegments } from '@/server/bridge/access';
import { notFound } from '@/server/bridge/http';
import type { Session } from '@/session';
import { ensure } from '@/shared/validate';

import {
  attachesDocument,
  digest,
  DOCUMENT_LIMIT,
  inject,
  sourcePolicy,
} from './documents';
import {
  isHtml,
  type PageSource,
  sourceFileError,
  sourceRoot,
  within,
} from './sources';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
};

async function safeFile(root: string, decoded: string) {
  const file = await fs
    .realpath(path.resolve(root, `.${decoded}`))
    .catch(sourceFileError);
  ensure(
    file !== root &&
      within(root, file) &&
      !path
        .relative(root, file)
        .split(path.sep)
        .some((part) => part.startsWith('.')),
    'Path escapes the shared directory',
    'FORBIDDEN',
    403,
  );
  return file;
}

async function serveFile(
  root: string,
  decoded: string,
  network: boolean,
  assets: DocumentAssets,
  demo: string | undefined,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  if (req.method !== 'GET' && req.method !== 'HEAD') notFound();
  ensure(
    !decoded.split('/').some((part) => part.startsWith('.')),
    'Hidden files are forbidden',
    'FORBIDDEN',
    403,
  );
  const file = await safeFile(root, decoded);
  const type = MIME[path.extname(file).toLowerCase()];
  ensure(type, 'This file type is not shared', 'FORBIDDEN', 403);
  const stat = await fs.stat(file).catch(sourceFileError);
  ensure(stat.isFile(), 'Not a file', 'FORBIDDEN', 403);
  ensure(stat.size <= DOCUMENT_LIMIT, 'Asset exceeds 8 MiB', 'TOO_LARGE', 413);
  const bytes =
    req.method === 'HEAD'
      ? null
      : await fs.readFile(file).catch(sourceFileError);
  ensure(
    !bytes || bytes.length <= DOCUMENT_LIMIT,
    'Asset exceeds 8 MiB',
    'TOO_LARGE',
    413,
  );
  const body =
    bytes && attachesDocument(req.headers['sec-fetch-dest']) && isHtml(file)
      ? inject(
          bytes.toString('utf8'),
          {
            origin,
            page: file,
            revision: digest(bytes),
            ...(file === demo ? { demo: true } : {}),
          },
          assets,
        )
      : bytes;
  res.writeHead(
    200,
    noStore(type, {
      'content-security-policy': sourcePolicy(origin, network),
      ...(body === null
        ? {}
        : { 'content-length': String(Buffer.byteLength(body)) }),
    }),
  );
  res.end(body);
}

export function bindFileSource(
  { value, network }: Session['source'],
  directory: string,
  assets: DocumentAssets,
): PageSource {
  // A saved receipt can outlive its file. Validate its root before binding.
  const root = sourceRoot(value, directory);
  const name = path.basename(value);
  const entry = '/' + name;
  const demo = value === demoSource(directory) ? value : undefined;
  return {
    entryPath: '/' + encodeURIComponent(name),
    fallback: (target, origin, req, res) => {
      checkSegments(target);
      return serveFile(
        root,
        target.decoded === '/' ? entry : target.decoded,
        network,
        assets,
        demo,
        origin,
        req,
        res,
      );
    },
  };
}
