/** Documents of a local app, within the size limit. */
import http, { type IncomingMessage } from 'node:http';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

import { ensure, Failure } from '@/shared/validate';

import { DOCUMENT_LIMIT } from './documents';

const decompressors = new Map<string, typeof gunzipSync>([
  ['gzip', gunzipSync],
  ['deflate', inflateSync],
  ['br', brotliDecompressSync],
]);

async function collectBytes(stream: IncomingMessage) {
  const parts: Buffer[] = [];
  let count = 0;
  for await (const part of stream) {
    const buf = Buffer.from(part);
    count += buf.length;
    ensure(
      count <= DOCUMENT_LIMIT,
      'Upstream document exceeds 8 MiB',
      'TOO_LARGE',
      413,
    );
    parts.push(buf);
  }
  return Buffer.concat(parts);
}

function decode(bytes: Buffer, encoding: string | undefined) {
  const decompress = decompressors.get(encoding ?? '');
  return decompress
    ? decompress(bytes, { maxOutputLength: DOCUMENT_LIMIT })
    : bytes;
}

export async function collect(stream: IncomingMessage) {
  return decode(await collectBytes(stream), stream.headers['content-encoding']);
}

function decodeDocument(bytes: Buffer, encoding: string | undefined) {
  try {
    return decode(bytes, encoding);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      throw new Failure(413, 'TOO_LARGE', 'Upstream document exceeds 8 MiB');
    throw new Failure(
      502,
      'UPSTREAM',
      'Invalid compressed local application response',
    );
  }
}
async function readDocument(response: IncomingMessage) {
  const { statusCode, headers } = response;
  try {
    ensure(
      statusCode === 200,
      `Local app returned ${statusCode}. Open its final route explicitly.`,
      'UPSTREAM',
      502,
    );
    ensure(
      headers['content-type']?.includes('text/html'),
      'Source did not return HTML',
      'UPSTREAM',
      502,
    );
    const bytes = await collectBytes(response);
    return decodeDocument(bytes, headers['content-encoding']);
  } catch (error) {
    const interrupted = response.aborted || response.errored === error;
    response.destroy();
    if (interrupted && !(error instanceof Failure))
      throw new Failure(
        502,
        'UPSTREAM',
        'Local application response interrupted',
      );
    throw error;
  }
}
export async function fetchDocument(url: URL): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const request = http.get(url, {
    headers: { accept: 'text/html', 'accept-encoding': 'identity' },
    timeout: 15000,
  });
  request.on('response', (response) => resolve(readDocument(response)));
  request.on('timeout', () =>
    request.destroy(
      new Failure(502, 'UPSTREAM', 'Local application timed out'),
    ),
  );
  request.on('error', (error) =>
    reject(
      error instanceof Failure
        ? error
        : new Failure(502, 'UPSTREAM', 'Could not reach the local application'),
    ),
  );
  return promise;
}
