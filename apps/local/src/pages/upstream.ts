import type { IncomingMessage } from 'node:http';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

import { ensure, Failure } from '@humagent/server/validation';

import { DOCUMENT_LIMIT, documentLimitMessage } from './documents';

const decompressors = new Map<string, typeof gunzipSync>([
  ['br', brotliDecompressSync],
  ['gzip', gunzipSync],
  ['deflate', inflateSync],
]);
const TOO_LARGE = documentLimitMessage('Upstream document');

export async function collectDocument(response: IncomingMessage) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response) {
    const bytes = Buffer.from(part);
    size += bytes.length;
    ensure(size <= DOCUMENT_LIMIT, TOO_LARGE, 'TOO_LARGE', 413);
    parts.push(bytes);
  }
  const bytes = Buffer.concat(parts, size);
  const encoding = response.headers['content-encoding']?.trim().toLowerCase();
  if (!encoding || encoding === 'identity') return bytes;
  const decompress = decompressors.get(encoding);
  ensure(decompress, 'Unsupported upstream document encoding', 'UPSTREAM', 502);
  try {
    return decompress(bytes, { maxOutputLength: DOCUMENT_LIMIT });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      throw new Failure(413, 'TOO_LARGE', TOO_LARGE);
    throw new Failure(
      502,
      'UPSTREAM',
      'Invalid compressed local application response',
    );
  }
}
