/** Read-only serving of an HTML source and the assets beside it. */
import { type BigIntStats, constants } from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

import { JSON_MIME } from '@humagent/contracts/wire';
import type { Artifact } from '@humagent/core/artifact';
import { ensure } from '@humagent/core/errors';

import type { DocumentAssets } from '#runtime/assets';
import { ensureSafeSegments } from '#runtime/http/paths';
import {
  CONTENT_LENGTH_HEADER,
  CONTENT_SECURITY_POLICY_HEADER,
  CSS_MIME,
  HTML_UTF8,
  noStore,
  notFound,
  SCRIPT_MIME,
} from '#runtime/http/response';

import {
  digest,
  DOCUMENT_LIMIT,
  documentLimitMessage,
  FETCH_DESTINATION_HEADER,
  inject,
  isDocumentRequest,
  sourcePolicy,
} from './documents';
import {
  isHtml,
  isWithinDirectory,
  type PageSource,
  requireSourceRoot,
  sourceFileError,
} from './sources';

const TOO_LARGE = documentLimitMessage('Asset');
const JPEG_MIME = 'image/jpeg';
const MIME: Record<string, string> = {
  '.html': HTML_UTF8,
  '.htm': HTML_UTF8,
  '.js': SCRIPT_MIME,
  '.mjs': SCRIPT_MIME,
  '.css': CSS_MIME,
  '.json': JSON_MIME,
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': JPEG_MIME,
  '.jpeg': JPEG_MIME,
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
};

async function requireSharedFile(root: string, decoded: string) {
  ensure(
    !decoded.split('/').some((part) => part.startsWith('.')),
    'Hidden files are forbidden',
    'FORBIDDEN',
  );
  const file = await fs
    .realpath(path.resolve(root, `.${decoded}`))
    .catch(sourceFileError);
  ensure(
    file !== root &&
      isWithinDirectory(root, file) &&
      !path
        .relative(root, file)
        .split(path.sep)
        .some((part) => part.startsWith('.')),
    'Path escapes the shared directory',
    'FORBIDDEN',
  );
  return file;
}

interface RevisionCache {
  current?: { readonly stat: BigIntStats; readonly revision: string };
}

function isSameRevisionStat(a: BigIntStats, b: BigIntStats) {
  return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

function isSameReadStat(a: BigIntStats, b: BigIntStats) {
  return isSameRevisionStat(a, b) && a.dev === b.dev && a.ctimeNs === b.ctimeNs;
}

/** Hash the same bytes as the page bootstrap. */
async function fileRevision(
  root: string,
  decoded: string,
  cache: RevisionCache,
) {
  const file = await requireSharedFile(root, decoded);
  if (!isHtml(file)) return;
  const stat = await fs.lstat(file, { bigint: true });
  if (!stat.isFile() || stat.size > BigInt(DOCUMENT_LIMIT)) return;
  if (cache.current && isSameRevisionStat(stat, cache.current.stat))
    return cache.current.revision;
  cache.current = undefined;
  const handle = await fs.open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await handle.stat({ bigint: true });
    if (!isSameReadStat(stat, before)) return;
    const bytes = await handle.readFile();
    const latest = await fs.lstat(file, { bigint: true });
    if (BigInt(bytes.length) !== stat.size || !isSameReadStat(stat, latest))
      return;
    const revision = digest(bytes);
    cache.current = { stat, revision };
    return revision;
  } finally {
    await handle.close();
  }
}

function watchFileRevision(root: string, page: string) {
  const decoded = '/' + path.relative(root, page).split(path.sep).join('/');
  const cache: RevisionCache = {};
  return () => fileRevision(root, decoded, cache);
}

async function serveFile(
  root: string,
  decoded: string,
  network: boolean,
  assets: DocumentAssets,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  if (req.method !== 'GET' && req.method !== 'HEAD') notFound();
  const file = await requireSharedFile(root, decoded);
  const type = MIME[path.extname(file).toLowerCase()];
  ensure(type, 'This file type is not shared', 'FORBIDDEN');
  const stat = await fs.stat(file).catch(sourceFileError);
  ensure(stat.isFile(), 'Not a file', 'FORBIDDEN');
  ensure(stat.size <= DOCUMENT_LIMIT, TOO_LARGE, 'TOO_LARGE');
  const bytes =
    req.method === 'HEAD'
      ? null
      : await fs.readFile(file).catch(sourceFileError);
  ensure(!bytes || bytes.length <= DOCUMENT_LIMIT, TOO_LARGE, 'TOO_LARGE');
  const body =
    bytes &&
    isDocumentRequest(req.headers[FETCH_DESTINATION_HEADER]) &&
    isHtml(file)
      ? inject(
          bytes.toString('utf8'),
          {
            origin,
            page: file,
            revision: digest(bytes),
          },
          assets,
        )
      : bytes;
  res.writeHead(
    200,
    noStore(type, {
      [CONTENT_SECURITY_POLICY_HEADER]: sourcePolicy(origin, network),
      ...(body === null
        ? {}
        : { [CONTENT_LENGTH_HEADER]: String(Buffer.byteLength(body)) }),
    }),
  );
  res.end(body);
}

export function bindFileSource(
  { value, network }: Artifact['source'],
  directory: string,
  assets: DocumentAssets,
): PageSource {
  // A saved receipt can outlive its file. Validate its root before binding.
  const root = requireSourceRoot(value, directory);
  const name = path.basename(value);
  const entry = '/' + name;
  return {
    entryPath: '/' + encodeURIComponent(name),
    fallback: (target, origin, req, res) => {
      ensureSafeSegments(target);
      return serveFile(
        root,
        target.decoded === '/' ? entry : target.decoded,
        network,
        assets,
        origin,
        req,
        res,
      );
    },
    watchRevision: (page) => watchFileRevision(root, page),
  };
}
