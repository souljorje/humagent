import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import net from 'node:net';
import { type Duplex, pipeline } from 'node:stream';
import { MIMEType } from 'node:util';

import {
  CACHE_CONTROL_HEADER,
  CONTENT_TYPE_HEADER,
  NO_STORE,
  OWNER_KEY_HEADER,
  WATCH_KEY_PREFIX,
  WATCH_PROTOCOL,
  WEBSOCKET_PROTOCOL_HEADER,
} from '@humagent/contracts/wire';
import { ensure, OperationError } from '@humagent/core/errors';
import { attempt } from '@humagent/shared';

import { findAppUrl, requireAppUrl } from '#runtime/app-url';
import type { DocumentAssets } from '#runtime/assets';
import { INVALID_ORIGIN } from '#runtime/http/auth';
import {
  CONTENT_ENCODING_HEADER,
  CONTENT_LENGTH_HEADER,
  HTML_MIME,
  sendFailure,
} from '#runtime/http/response';

import {
  digest,
  FETCH_DESTINATION_HEADER,
  inject,
  isDocumentRequest,
} from './documents';
import type { PageSource } from './sources';
import { collectDocument } from './upstream';

const REQUEST_TIMEOUT = 15000;
const UPGRADE_TIMEOUT = 10000;
const CONNECT_TIMEOUT = 2000;
// `localhost` can bind either loopback address. Try IPv4 first.
const ADDRESSES = ['127.0.0.1', '::1'];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NO_FULL_BODY = new Set([204, 205, 206, 304]);
const TRANSFER_ENCODING_HEADER = 'transfer-encoding';
const SET_COOKIE_HEADER = 'set-cookie';
const HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  TRANSFER_ENCODING_HEADER,
  'upgrade',
];

interface Application {
  readonly upstream: URL;
  /** The loopback name and port that the app receives as `Host`. */
  readonly host: string;
  readonly credentials: readonly string[];
  /** The loopback address that answered last. */
  address?: Promise<string>;
}

function isReachable(host: string, port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port, timeout: CONNECT_TIMEOUT });
    const settle = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
    socket.once('timeout', () => settle(false));
  });
}

async function resolveUpstreamAddress(port: number) {
  for (const address of ADDRESSES)
    if (await isReachable(address, port)) return address;
  return ADDRESSES[0]!;
}

function addressOf(application: Application) {
  application.address ??= resolveUpstreamAddress(
    Number(application.upstream.port || 80),
  );
  return application.address;
}

/** Find the address again when the app stops answering on it. */
function forgetAddress(
  application: Application,
  address: Promise<string>,
  error: unknown,
) {
  if (
    (error as NodeJS.ErrnoException).code === 'ECONNREFUSED' &&
    application.address === address
  )
    application.address = undefined;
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
  { host, credentials }: Application,
) {
  const { headers } = request;
  const forwarded = forwardHeaders(headers, [
    OWNER_KEY_HEADER,
    WEBSOCKET_PROTOCOL_HEADER,
  ]);
  const bearer = /^Bearer[ \t]+(\S+)$/i.exec(
    headers.authorization?.trim() ?? '',
  );
  if (bearer?.[1] && credentials.includes(bearer[1]))
    delete forwarded.authorization;
  return {
    ...forwarded,
    host,
    ...(headers.origin === origin ? { origin: 'http://' + host } : {}),
  } satisfies IncomingHttpHeaders;
}

function destination(address: string, upstream: URL, route: string) {
  return {
    hostname: address,
    port: upstream.port,
    path: route,
    agent: false as const,
  };
}

/** Keep app cookies on the session origin. */
const withoutDomain = (cookie: string) =>
  cookie
    .split(';')
    .filter((part, index) => !index || !/^\s*domain\s*(?:=|$)/i.test(part))
    .join(';');

function appHeaders(headers: IncomingHttpHeaders) {
  const forwarded = forwardHeaders(headers, []);
  const cookies = headers[SET_COOKIE_HEADER];
  return cookies
    ? { ...forwarded, [SET_COOKIE_HEADER]: cookies.map(withoutDomain) }
    : forwarded;
}

interface ResponseOptions {
  /** The session origin. */
  readonly origin: string;
  /** The upstream URL of the request. */
  readonly page: string;
  readonly redirect: boolean;
  /** Inject the SDK into the full HTML body. */
  readonly inject: boolean;
}

const upstreamFailure = (error: unknown, message: string) =>
  error instanceof OperationError
    ? error
    : new OperationError('UPSTREAM', message);

/** Keep a redirect on the session origin and preserve the app's fragment. */
function redirectLocation(location: string, { origin, page }: ResponseOptions) {
  const redirect = URL.parse(location, page);
  const target = redirect
    ? findAppUrl(redirect.href.split('#')[0]!)
    : undefined;
  ensure(
    redirect && target?.origin === new URL(page).origin,
    'Redirect leaves configured local application',
    'UPSTREAM_REDIRECT',
  );
  return origin + target.pathname + target.search + redirect.hash;
}

async function sendResponse(
  res: ServerResponse,
  response: IncomingMessage,
  options: ResponseOptions,
  assets: DocumentAssets,
) {
  const status = response.statusCode ?? 502;
  const headers = appHeaders(response.headers);
  if (options.redirect)
    headers.location = redirectLocation(String(headers.location), options);
  if (options.inject) {
    const bytes = await collectDocument(response);
    const type = new MIMEType(response.headers[CONTENT_TYPE_HEADER]!);
    const text = decodeDocument(bytes, type.params.get('charset'));
    const body = inject(
      text,
      { origin: options.origin, page: options.page, revision: digest(bytes) },
      assets,
    );
    delete headers[CONTENT_ENCODING_HEADER];
    delete headers.etag;
    delete headers['last-modified'];
    type.params.set('charset', 'utf-8');
    headers[CONTENT_TYPE_HEADER] = type.toString();
    headers[CONTENT_LENGTH_HEADER] = String(Buffer.byteLength(body));
    headers[CACHE_CONTROL_HEADER] = NO_STORE;
    res.writeHead(status, headers);
    res.end(body);
    return;
  }
  res.writeHead(status, headers);
  if (mediaType(response) === 'text/event-stream') res.flushHeaders();
  pipeline(response, res, () => {});
}

function decodeDocument(bytes: Buffer, charset: string | null) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) charset = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) charset = 'utf-16be';
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    charset = 'utf-8';
  const [, decoder] = attempt(() => new TextDecoder(charset ?? 'utf-8'));
  return (decoder ?? new TextDecoder()).decode(bytes);
}

function mediaType(response: IncomingMessage) {
  return response.headers[CONTENT_TYPE_HEADER]?.split(';')[0]
    ?.trim()
    .toLowerCase();
}

async function proxyApplication(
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
    INVALID_ORIGIN,
    'FORBIDDEN',
  );
  const attach =
    req.method !== 'HEAD' &&
    isDocumentRequest(req.headers[FETCH_DESTINATION_HEADER]);
  const headers: IncomingHttpHeaders = {
    ...requestHeaders(req, origin, application),
    'accept-encoding': 'identity',
  };
  const encoding = req.headers[TRANSFER_ENCODING_HEADER];
  if (encoding) headers[TRANSFER_ENCODING_HEADER] = encoding;
  if (attach && req.method === 'GET') {
    delete headers['if-modified-since'];
    delete headers['if-none-match'];
  }
  const address = addressOf(application);
  const hostname = await address;
  if (res.destroyed) return;
  const request = http.request({
    ...destination(hostname, upstream, route),
    method: req.method,
    headers,
    timeout: REQUEST_TIMEOUT,
  });
  request.on('response', (response) => {
    // The timeout covers the wait for headers. A stream may pause after them.
    request.setTimeout(0);
    const status = response.statusCode ?? 502;
    const redirect =
      REDIRECTS.has(status) && response.headers.location !== undefined;
    const options = {
      origin,
      page: upstream.origin + route,
      redirect,
      inject:
        attach &&
        !redirect &&
        !NO_FULL_BODY.has(status) &&
        mediaType(response) === HTML_MIME,
    };
    sendResponse(res, response, options, assets).catch((error: unknown) => {
      response.destroy();
      sendFailure(
        res,
        upstreamFailure(error, 'Local application response interrupted'),
      );
    });
  });
  request.on('timeout', () =>
    request.destroy(
      new OperationError('UPSTREAM', 'Local application timed out'),
    ),
  );
  request.on('error', (error) => {
    forgetAddress(application, address, error);
    req.unpipe(request);
    req.resume();
    sendFailure(
      res,
      upstreamFailure(error, 'Could not reach the local application'),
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
  const headers = appHeaders(response.headers);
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
  ensure(req.headers.origin === origin, INVALID_ORIGIN, 'FORBIDDEN');
  const protocols = req.headers[WEBSOCKET_PROTOCOL_HEADER]?.split(',')
    .map((value) => value.trim())
    .filter(
      (value) =>
        value !== WATCH_PROTOCOL && !value.startsWith(WATCH_KEY_PREFIX),
    );
  const headers = {
    ...requestHeaders(req, origin, application),
    connection: 'Upgrade',
    upgrade: 'websocket',
    ...(protocols?.length
      ? { [WEBSOCKET_PROTOCOL_HEADER]: protocols.join(', ') }
      : {}),
  };
  const address = addressOf(application);
  address.then((hostname) => {
    if (!socket.destroyed)
      openUpgrade(application, address, hostname, route, headers, socket, head);
  });
}

function openUpgrade(
  application: Application,
  address: Promise<string>,
  hostname: string,
  route: string,
  headers: IncomingHttpHeaders,
  socket: Duplex,
  head: Buffer,
) {
  const request = http.request({
    ...destination(hostname, application.upstream, route),
    headers,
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
  request.on('error', (error) => {
    forgetAddress(application, address, error);
    socket.destroy();
  });
  request.on('timeout', cancel);
  request.end();
}

/** The app receives the configured `host` as `Host`. */
export function bindAppSource(
  value: string,
  assets: DocumentAssets,
  credentials: readonly string[],
  host: string,
): PageSource {
  const upstream = requireAppUrl(value);
  const application = { upstream, host, credentials };
  return {
    entryPath: upstream.href.slice(upstream.origin.length),
    fallback: ({ route }, origin, req, res) =>
      proxyApplication(application, assets, route, origin, req, res),
    upgrade: (route, origin, req, socket, head) =>
      upgradeApplication(application, route, origin, req, socket, head),
  };
}
