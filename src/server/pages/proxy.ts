import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { type Duplex, pipeline } from 'node:stream';
import { MIMEType } from 'node:util';

import { LIVE_KEY_PREFIX, LIVE_PROTOCOL, OWNER_KEY_HEADER } from '@/protocol';
import type { DocumentAssets } from '@/server/assets';
import { sendFailure } from '@/server/bridge/http';
import { ensure, Failure } from '@/shared/validate';

import { attachesDocument, digest, inject } from './documents';
import { appUrl, type PageSource } from './sources';
import { collectDocument } from './upstream';

const REQUEST_TIMEOUT = 15000;
const UPGRADE_TIMEOUT = 10000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NO_FULL_BODY = new Set([204, 205, 206, 304]);
const HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

interface Application {
  readonly upstream: URL;
  readonly credentials: readonly string[];
}

function forwardHeaders(headers: IncomingHttpHeaders, drop: readonly string[]) {
  const connection =
    headers.connection?.split(',').map((name) => name.trim().toLowerCase()) ??
    [];
  const excluded = new Set([...HOP_HEADERS, ...connection, ...drop]);
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !excluded.has(name)),
  );
}

function requestHeaders(
  request: IncomingMessage,
  origin: string,
  { upstream, credentials }: Application,
) {
  const { headers } = request;
  const forwarded = forwardHeaders(headers, [
    'cookie',
    OWNER_KEY_HEADER,
    'sec-websocket-protocol',
  ]);
  const bearer = /^Bearer[ \t]+(\S+)$/i.exec(
    headers.authorization?.trim() ?? '',
  );
  if (bearer?.[1] && credentials.includes(bearer[1]))
    delete forwarded.authorization;
  return {
    ...forwarded,
    host: upstream.host,
    ...(headers.origin === origin ? { origin: upstream.origin } : {}),
  } satisfies IncomingHttpHeaders;
}

function destination(upstream: URL, route: string) {
  return {
    hostname: upstream.hostname,
    port: upstream.port,
    path: route,
    agent: false as const,
  };
}

function responseHeaders(
  response: IncomingMessage,
  origin: string,
  page: string,
) {
  const headers = forwardHeaders(response.headers, ['set-cookie']);
  if (headers.location && REDIRECTS.has(response.statusCode ?? 502)) {
    const redirect = URL.parse(String(headers.location), page);
    if (redirect?.hostname === 'localhost') redirect.hostname = '127.0.0.1';
    ensure(
      redirect &&
        redirect.protocol === 'http:' &&
        redirect.origin === new URL(page).origin &&
        !redirect.username &&
        !redirect.password,
      'Redirect leaves configured local application',
      'UPSTREAM_REDIRECT',
      502,
    );
    headers.location =
      origin + redirect.pathname + redirect.search + redirect.hash;
  }
  return headers;
}

async function sendResponse(
  res: ServerResponse,
  response: IncomingMessage,
  origin: string,
  page: string,
  assets: DocumentAssets | undefined,
  eventStream: boolean,
) {
  const status = response.statusCode ?? 502;
  const headers = responseHeaders(response, origin, page);
  if (
    assets &&
    !NO_FULL_BODY.has(status) &&
    !(headers.location && REDIRECTS.has(status)) &&
    mediaType(response) === 'text/html'
  ) {
    const bytes = await collectDocument(response);
    const type = new MIMEType(response.headers['content-type']!);
    const text = decodeDocument(bytes, type.params.get('charset'));
    const body = inject(
      text,
      { origin, page, revision: digest(bytes) },
      assets,
    );
    delete headers['content-encoding'];
    delete headers.etag;
    delete headers['last-modified'];
    type.params.set('charset', 'utf-8');
    headers['content-type'] = type.toString();
    headers['content-length'] = String(Buffer.byteLength(body));
    headers['cache-control'] = 'no-store';
    res.writeHead(status, headers);
    res.end(body);
    return;
  }
  res.writeHead(status, headers);
  if (eventStream) res.flushHeaders();
  pipeline(response, res, () => {});
}

function decodeDocument(bytes: Buffer, charset: string | null) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) charset = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) charset = 'utf-16be';
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    charset = 'utf-8';
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset ?? 'utf-8');
  } catch {
    decoder = new TextDecoder();
  }
  return decoder.decode(bytes);
}

function mediaType(response: IncomingMessage) {
  return response.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
}

function proxyApplication(
  application: Application,
  assets: DocumentAssets,
  route: string,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  const { upstream } = application;
  const read = req.method === 'GET' || req.method === 'HEAD';
  ensure(
    read || req.headers.origin === undefined || req.headers.origin === origin,
    'Invalid origin',
    'FORBIDDEN',
    403,
  );
  const attach =
    req.method !== 'HEAD' && attachesDocument(req.headers['sec-fetch-dest']);
  const headers: IncomingHttpHeaders = {
    ...requestHeaders(req, origin, application),
    'accept-encoding': 'identity',
  };
  if (req.headers['transfer-encoding'])
    headers['transfer-encoding'] = req.headers['transfer-encoding'];
  if (attach && req.method === 'GET') {
    delete headers['if-modified-since'];
    delete headers['if-none-match'];
  }
  const request = http.request({
    ...destination(upstream, route),
    method: req.method,
    headers,
    timeout: REQUEST_TIMEOUT,
  });
  request.on('response', (response) => {
    const eventStream = mediaType(response) === 'text/event-stream';
    if (eventStream) request.setTimeout(0);
    void sendResponse(
      res,
      response,
      origin,
      upstream.origin + route,
      attach ? assets : undefined,
      eventStream,
    ).catch((error: unknown) => {
      response.destroy();
      sendFailure(
        res,
        error instanceof Failure
          ? error
          : new Failure(
              502,
              'UPSTREAM',
              'Local application response interrupted',
            ),
      );
    });
  });
  request.on('timeout', () =>
    request.destroy(
      new Failure(502, 'UPSTREAM', 'Local application timed out'),
    ),
  );
  request.on('error', (error) => {
    req.unpipe(request);
    req.resume();
    sendFailure(
      res,
      error instanceof Failure
        ? error
        : new Failure(502, 'UPSTREAM', 'Could not reach the local application'),
    );
  });
  req.once('error', () => request.destroy());
  res.once('close', () => {
    if (!res.writableEnded) request.destroy();
  });
  req.pipe(request);
}

/** Forward the handshake, then join both sockets. */
function connectSockets(
  socket: Duplex,
  head: Buffer,
  response: IncomingMessage,
  peer: Duplex,
  initial: Buffer,
) {
  if (socket.destroyed) {
    peer.destroy();
    return;
  }
  const headers = forwardHeaders(response.headers, ['set-cookie']);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n',
  );
  for (const [name, value] of Object.entries(headers)) {
    for (const line of Array.isArray(value) ? value : [value])
      if (line !== undefined) socket.write(name + ': ' + line + '\r\n');
  }
  socket.write('\r\n');
  if (initial.length) socket.write(initial);
  if (head.length) peer.write(head);
  peer.on('error', () => socket.destroy());
  socket.on('error', () => peer.destroy());
  peer.once('close', () => socket.destroy());
  socket.once('close', () => peer.destroy());
  peer.pipe(socket);
  socket.pipe(peer);
}

function upgradeApplication(
  application: Application,
  route: string,
  origin: string,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) {
  const { upstream } = application;
  ensure(req.headers.origin === origin, 'Invalid origin', 'FORBIDDEN', 403);
  const protocols = req.headers['sec-websocket-protocol']
    ?.split(',')
    .map((value) => value.trim())
    .filter(
      (value) => value !== LIVE_PROTOCOL && !value.startsWith(LIVE_KEY_PREFIX),
    );
  const request = http.request({
    ...destination(upstream, route),
    headers: {
      ...requestHeaders(req, origin, application),
      connection: 'Upgrade',
      upgrade: 'websocket',
      ...(protocols?.length
        ? { 'sec-websocket-protocol': protocols.join(', ') }
        : {}),
    },
    timeout: UPGRADE_TIMEOUT,
  });
  const cancel = () => request.destroy();
  socket.once('close', cancel);
  request.on('upgrade', (response, peer, initial) => {
    socket.off('close', cancel);
    connectSockets(socket, head, response, peer, initial);
  });
  request.on('response', (response) => {
    response.destroy();
    socket.destroy();
  });
  request.on('error', () => socket.destroy());
  request.on('timeout', cancel);
  request.end();
}

export function bindAppSource(
  value: string,
  assets: DocumentAssets,
  credentials: readonly string[],
): PageSource {
  const upstream = appUrl(value);
  const application = { upstream, credentials };
  return {
    entryPath: upstream.href.slice(upstream.origin.length),
    fallback: ({ route }, origin, req, res) =>
      proxyApplication(application, assets, route, origin, req, res),
    upgrade: (route, origin, req, socket, head) =>
      upgradeApplication(application, route, origin, req, socket, head),
  };
}
