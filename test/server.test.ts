import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import {
  LIVE_KEY_PREFIX,
  LIVE_PATH,
  LIVE_PROTOCOL,
  type LiveMessage,
  OPEN_PATH,
  OWNER_KEY_HEADER,
  RPC_PATH,
  RpcError,
} from '../dist/node/protocol.js';
import {
  agentClient,
  cliRunner,
  fixture,
  legacyFile,
  loopback,
  opened,
  ownerClient,
  sampleReview,
  sourceFixture,
  until,
} from './fixtures.ts';

const cli = fileURLToPath(new URL('../dist/node/cli.js', import.meta.url));
const { version } = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
const bodyLimit = 256 * 1024;
const guard = (code: string) => (error: unknown) =>
  error instanceof RpcError && error.code === code;

function post(
  origin: string,
  operation: string,
  body: string,
  headers: Record<string, string> = {},
) {
  return fetch(origin + RPC_PATH + '/' + operation, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function rawResponse(
  origin: string,
  path: string,
  headers?: http.OutgoingHttpHeaders,
) {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.get(origin, { path, headers }, (res) => {
      res.resume();
      resolve(res);
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res);
    });
    req.on('error', reject);
  });
}

async function rawStatus(
  origin: string,
  path: string,
  headers?: http.OutgoingHttpHeaders,
) {
  return (await rawResponse(origin, path, headers)).statusCode ?? 0;
}

/** Accept a WebSocket handshake and set a cookie for the app domain. */
function acceptUpgrade(request: http.IncomingMessage, socket: Duplex) {
  const accept = createHash('sha1')
    .update(
      request.headers['sec-websocket-key'] +
        '258EAFA5-E914-47DA-95CA-C5AB0DC85B11',
    )
    .digest('base64');
  socket.end(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Set-Cookie: socket=open; Domain=localhost; Path=/\r\n' +
      'Sec-WebSocket-Accept: ' +
      accept +
      '\r\n\r\n',
  );
}

function upgradeStatus(origin: string, protocol?: string, from = origin) {
  return rawStatus(origin, LIVE_PATH, {
    connection: 'Upgrade',
    upgrade: 'websocket',
    origin: from,
    'sec-websocket-version': '13',
    'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    ...(protocol ? { 'sec-websocket-protocol': protocol } : {}),
  });
}

function bootstrap(html: string) {
  const match =
    /<script type="application\/json" id="__humagent-bootstrap">([^<]*)<\/script>/.exec(
      html,
    );
  assert.ok(match);
  return JSON.parse(match[1]);
}

test('each loopback listener enforces its role and validates JSON before dispatch', async () => {
  const root = fixture('rpc');
  const home = path.join(root, 'state');
  const source = sourceFixture(root);
  const other = sourceFixture(root, 'other.html');
  const server = cliRunner(home);
  try {
    await server.run(source, '--no-open', '--no-wait');
    const record = server.record();
    const agent = agentClient(record);
    const first = ownerClient(
      await opened(agent.wait({ source, openOnly: true })),
    );
    const second = ownerClient(
      await opened(agent.wait({ source: other, openOnly: true })),
    );
    const ownerHeaders = { [OWNER_KEY_HEADER]: first.key };
    const agentHeaders = { authorization: 'Bearer ' + record.token };
    assert.notEqual(first.origin, second.origin);
    assert.notEqual(first.origin, record.origin);
    for (const [origin, name, headers, status] of [
      [first.origin, 'view', {}, 401],
      [first.origin, 'view', { [OWNER_KEY_HEADER]: second.key }, 401],
      [first.origin, 'view', agentHeaders, 401],
      [first.origin, 'view', { cookie: `session=${first.key}` }, 401],
      [first.origin, 'view?key=' + first.key, {}, 401],
      [first.origin, 'view', { ...ownerHeaders, origin: second.origin }, 403],
      [first.origin, 'status', ownerHeaders, 403],
      [record.origin, 'status', ownerHeaders, 401],
      [record.origin, 'status', { ...agentHeaders, origin: first.origin }, 403],
      [record.origin, 'view', agentHeaders, 403],
      [record.origin, '__proto__', agentHeaders, 404],
    ] as const)
      assert.equal(
        (await post(origin, name, '{}', headers)).status,
        status,
        name,
      );
    assert.equal(
      (
        await post(first.origin, 'view', '{}', {
          ...ownerHeaders,
          origin: first.origin,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await post(
          first.origin,
          'view',
          JSON.stringify({ session: second.key }),
          ownerHeaders,
        )
      ).status,
      400,
    );
    for (const key of ['__proto__', 'constructor', 'prototype'])
      assert.equal(
        (
          await post(
            first.origin,
            'saveDraft',
            `{"review":{},"local":[{"${key}":1}]}`,
            ownerHeaders,
          )
        ).status,
        400,
      );
    const review = sampleReview(source);
    for (const target of [
      { selector: 'h1', elementKey: 'client-handle' },
      { selector: 'h1', anchor: { quote: 'CLI test', index: 0 } },
      { selector: 'h1', point: { x: 0, y: 'top' } },
      { selector: 'h1', found: false },
    ]) {
      const response = await post(
        first.origin,
        'saveDraft',
        JSON.stringify({ review: { ...review, targets: [target] } }),
        ownerHeaders,
      );
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, 'INVALID_INPUT');
    }
    assert.deepEqual((await first.client.view({})).session.pending, []);
    for (const type of [
      'text/plain',
      'application/jsonx',
      'application/json, text/plain',
    ])
      assert.equal(
        (
          await post(first.origin, 'view', '{}', {
            ...ownerHeaders,
            'content-type': type,
          })
        ).status,
        415,
      );
    const payload = JSON.stringify({ instruction: '✅' });
    const exact = payload + ' '.repeat(bodyLimit - Buffer.byteLength(payload));
    assert.equal(Buffer.byteLength(exact), bodyLimit);
    assert.equal(
      (await post(first.origin, 'setInstruction', exact, ownerHeaders)).status,
      200,
    );
    assert.equal(
      (await post(first.origin, 'setInstruction', exact + ' ', ownerHeaders))
        .status,
      413,
    );
    const chunked = await fetch(first.origin + RPC_PATH + '/view', {
      method: 'POST',
      headers: { ...ownerHeaders, 'content-type': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(bodyLimit + 1));
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    assert.equal(chunked.status, 413);
    assert.equal(
      (
        await post(
          first.origin,
          'send',
          '{}'.padEnd(bodyLimit + 1),
          ownerHeaders,
        )
      ).status,
      413,
    );
    assert.equal(await upgradeStatus(first.origin), 401);
    assert.equal(
      await upgradeStatus(
        first.origin,
        `${LIVE_PROTOCOL}, ${LIVE_KEY_PREFIX}${second.key}`,
      ),
      401,
    );
    assert.equal(
      await upgradeStatus(
        first.origin,
        `${LIVE_PROTOCOL}, ${LIVE_KEY_PREFIX}${first.key}`,
        second.origin,
      ),
      403,
    );
    assert.equal(
      await upgradeStatus(
        record.origin,
        `${LIVE_PROTOCOL}, ${LIVE_KEY_PREFIX}${first.key}`,
      ),
      404,
    );
    assert.equal((await fetch(first.origin + '/health')).status, 404);
    assert.equal((await fetch(record.origin + OPEN_PATH)).status, 404);
    assert.equal(
      await rawStatus(record.origin, '/health', { host: 'localhost' }),
      403,
    );
    assert.equal(
      await rawStatus(first.origin, '/', { host: 'localhost' }),
      403,
    );
    assert.throws(
      () =>
        execFileSync('node', [cli, 'server', '--home', home], {
          stdio: 'pipe',
          timeout: 5000,
        }),
      (error: unknown) =>
        /SERVER_ACTIVE|Another server/.test(
          (error as { stdout: Buffer }).stdout.toString(),
        ),
    );
    const before = await first.client.view({});
    const sessions = path.join(home, 'sessions');
    fs.renameSync(sessions, sessions + '.saved');
    fs.writeFileSync(sessions, '');
    try {
      await assert.rejects(
        () => first.client.setInstruction({ instruction: 'Cannot persist' }),
        guard('ERROR'),
      );
      assert.deepEqual(await first.client.view({}), before);
    } finally {
      fs.unlinkSync(sessions);
      fs.renameSync(sessions + '.saved', sessions);
    }
    const pending = await first.client.view({});
    const status = await agent.status({});
    for (const response of [pending, status]) {
      assert.ok(!JSON.stringify(response).includes(first.key));
      assert.ok(!JSON.stringify(response).includes(record.token));
    }
  } finally {
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('file delivery uses the canonical directory, inert bootstrap, and startup assets', async () => {
  const root = fixture('files');
  const home = path.join(root, 'state');
  const source = sourceFixture(root, 'source #1.html');
  fs.appendFileSync(source, Buffer.from([0xff]));
  const assets = path.dirname(source);
  const built = path.join(root, 'dist');
  const unsafe = path.join(root, 'source.html');
  const sessions = path.join(home, 'sessions');
  const legacy = legacyFile(
    5,
    { kind: 'file', value: unsafe, root, network: false },
    'unsafe-legacy',
  );
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(
    path.join(sessions, 'unsafe-legacy.json'),
    JSON.stringify(legacy.file),
  );
  fs.cpSync(new URL('../dist', import.meta.url), built, { recursive: true });
  fs.copyFileSync(
    new URL('../package.json', import.meta.url),
    path.join(root, 'package.json'),
  );
  fs.writeFileSync(path.join(assets, 'app.js'), 'window.sourceOnly = true;');
  fs.writeFileSync(path.join(assets, 'style.css'), 'body { color: red; }');
  fs.writeFileSync(path.join(assets, '.private.txt'), 'hidden');
  fs.writeFileSync(path.join(assets, 'unsupported.md'), 'unsupported');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
  fs.symlinkSync(
    path.join(root, 'outside.txt'),
    path.join(assets, 'escape.txt'),
  );
  const server = cliRunner(home, 'node', path.join(built, 'node/cli.js'));
  try {
    const result = (await server.run(source, '--no-open', '--no-wait')).value;
    const { origin, key } = ownerClient(result);
    const join = await fetch(result.url);
    assert.equal(join.status, 200);
    assert.equal(join.headers.get('set-cookie'), null);
    assert.match(
      join.headers.get('content-security-policy') ?? '',
      /script-src 'self';/,
    );
    const document = await join.text();
    const { sourcePath }: { sourcePath: string } = bootstrap(document);
    assert.equal(sourcePath, '/source%20%231.html');
    assert.ok(!document.includes(key));
    assert.ok(!document.includes('CLI test'));
    const escapedAsset = path.join(assets, 'asset%20name.txt');
    fs.writeFileSync(escapedAsset, 'Literal percent escape');
    assert.equal(
      await (await fetch(origin + '/asset%2520name.txt')).text(),
      'Literal percent escape',
    );
    const response = await fetch(origin + sourcePath);
    assert.match(
      response.headers.get('content-security-policy') ?? '',
      /default-src 'none'; script-src 'self';/,
    );
    const html = await response.text();
    const data = bootstrap(html);
    assert.equal(data.page, fs.realpathSync(source));
    assert.equal(data.origin, origin);
    assert.equal(
      bootstrap(await (await fetch(origin + '/')).text()).page,
      data.page,
    );
    assert.match(data.revision, /^[a-f\d]{64}$/);
    assert.match(html, /CLI test/);
    assert.ok(!html.includes(key));
    for (const destination of ['document', 'iframe', 'empty']) {
      const asset: Response = await fetch(origin + sourcePath, {
        headers: { 'sec-fetch-dest': destination },
      });
      assert.equal(asset.status, 200, destination);
      assert.equal(
        asset.headers.get('content-security-policy'),
        response.headers.get('content-security-policy'),
      );
      if (destination === 'empty')
        assert.deepEqual(
          Buffer.from(await asset.arrayBuffer()),
          fs.readFileSync(source),
        );
      else assert.equal(await asset.text(), html, destination);
    }

    const urls = [document, html].map((page) => {
      const script = /<script type="module" src="([^"]+)"><\/script>/.exec(
        page,
      );
      assert.ok(script);
      return origin + script[1];
    });
    const originals = await Promise.all(
      urls.map(async (url) => {
        const asset = await fetch(url);
        assert.match(
          asset.headers.get('content-type') ?? '',
          /text\/javascript/,
        );
        return asset.text();
      }),
    );
    fs.rmSync(path.join(built, 'client'), { recursive: true });
    for (const [index, url] of urls.entries())
      assert.equal(await (await fetch(url)).text(), originals[index]);

    for (const route of ['/style.css', '/app.js'])
      assert.equal((await fetch(origin + route)).status, 200);
    assert.equal((await fetch(origin + '/missing.js')).status, 404);
    for (const route of [
      '/unsupported.md',
      '/escape.txt',
      '/.private.txt',
      '/x/../app.js',
      '/x/%2e%2e/app.js',
      '/%2Eprivate.txt',
      '/a%2f..%2fapp.js',
    ])
      assert.equal(await rawStatus(origin, route), 403, route);
    assert.equal(await rawStatus(origin, '/%zz'), 400);
    const agent = agentClient(server.record());
    await assert.rejects(
      () =>
        Array.fromAsync(
          agent.wait({ source: unsafe, done: 'outstanding', openOnly: true }),
        ),
      guard('FORBIDDEN'),
    );
    await agent.end({ session: 'unsafe-legacy', discard: true });
    assert.deepEqual(
      await Array.fromAsync(
        agent.wait({ source: unsafe, done: 'outstanding' }),
      ),
      [
        {
          event: 'result',
          result: { status: 'ended', session: 'unsafe-legacy' },
        },
      ],
    );
    fs.writeFileSync(unsafe, '<h1>unsafe root</h1>');
    await assert.rejects(
      () => opened(agent.wait({ source: unsafe, openOnly: true })),
      guard('FORBIDDEN'),
    );
    await assert.rejects(
      () =>
        opened(
          agent.wait({
            source: path.join(assets, 'missing.html'),
            openOnly: true,
          }),
        ),
      guard('NOT_FOUND'),
    );
    await assert.rejects(
      () =>
        opened(
          agent.wait({ source: path.join(assets, 'app.js'), openOnly: true }),
        ),
      guard('INVALID_INPUT'),
    );
    await assert.rejects(
      () =>
        opened(
          agent.wait({ source: 'https://127.0.0.1:1234/', openOnly: true }),
        ),
      guard('INVALID_INPUT'),
    );
  } finally {
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the app proxy confines requests and upgrades to the bound loopback app', async () => {
  const home = fixture('app-proxy');
  const server = cliRunner(home);
  const document = Buffer.from(
    '<!doctype html><title>Local app</title><p>Café</p>',
  );
  const legacyDocument = Buffer.from(
    '<!doctype html><p>Café \x80</p>',
    'latin1',
  );
  const policy = "default-src 'self'; script-src 'self'; object-src 'none'";
  const large = gzipSync(Buffer.alloc(8 * 1024 * 1024 + 1));
  const calls: { route: string; headers: http.IncomingHttpHeaders }[] = [];
  let foreignHits = 0;
  const other = await loopback((_, response) => {
    foreignHits++;
    response.end();
  });
  const app = await loopback((request, response) => {
    const route = request.url ?? '';
    calls.push({ route, headers: request.headers });
    if (route === '/local') {
      response.writeHead(302, { location: './editor?name=a%2Fb#main' }).end();
      return;
    }
    if (route === '/foreign') {
      response.writeHead(302, { location: other.origin + '/outside' }).end();
      return;
    }
    if (route === '/created') {
      response
        .writeHead(201, { location: other.origin + '/resource' })
        .end('Created');
      return;
    }
    if (route === '/legacy-charset') {
      response.setHeader('content-type', 'text/html; charset="windows-1252"');
      response.end(legacyDocument);
      return;
    }
    if (route === '/echo') {
      response.setHeader('content-type', 'text/plain');
      response.write(request.method + '\n');
      request.pipe(response);
      return;
    }
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.setHeader('content-security-policy', policy);
    response.setHeader('set-cookie', [
      'app=value; Domain=127.0.0.1; Path=/',
      'theme=dark;domain=.localhost;HttpOnly',
    ]);
    if (route === '/missing') response.statusCode = 404;
    if (route === '/oversized') {
      response.setHeader('content-encoding', 'gzip').end(large);
      return;
    }
    if (route === '/compressed') {
      response.setHeader('content-encoding', 'gzip').end(gzipSync(document));
      return;
    }
    response.setHeader('content-length', document.length).end(document);
  });
  app.server.on('upgrade', (request, socket) => {
    calls.push({ route: request.url ?? '', headers: request.headers });
    acceptUpgrade(request, socket);
  });
  const ipv6Calls: { route: string; headers: http.IncomingHttpHeaders }[] = [];
  const ipv6 = await loopback((request, response) => {
    ipv6Calls.push({ route: request.url ?? '', headers: request.headers });
    response.setHeader('content-type', 'text/plain').end('IPv6 app');
  }, '::1');
  ipv6.server.on('upgrade', (request, socket) => {
    ipv6Calls.push({ route: request.url ?? '', headers: request.headers });
    acceptUpgrade(request, socket);
  });
  try {
    const route = '/editor?name=a%2Fb&repeat=a&repeat=b';
    const start = (
      await server.run(app.origin + route, '--no-wait', '--no-open')
    ).value;
    const { origin, key, client } = ownerClient(start);
    const record = server.record();
    const agent = agentClient(record);
    for (const source of [
      other.origin.replace('127.0.0.1', 'example.com'),
      'http://name@127.0.0.1/',
    ]) {
      await assert.rejects(
        () => opened(agent.wait({ source, openOnly: true })),
        (error: unknown) =>
          guard('INVALID_INPUT')(error) &&
          (error as Error).message.endsWith(
            'Specify an HTTP address on localhost, 127.0.0.1, or [::1] without credentials',
          ),
      );
    }
    for (const destination of [
      undefined,
      'document',
      'iframe',
      'empty',
      'image',
    ]) {
      const response = await fetch(origin + route, {
        headers: destination ? { 'sec-fetch-dest': destination } : {},
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-security-policy'), policy);
      assert.deepEqual(response.headers.getSetCookie(), [
        'app=value; Path=/',
        'theme=dark;HttpOnly',
      ]);
      if (destination === 'empty' || destination === 'image')
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), document);
      else {
        const html = await response.text();
        assert.deepEqual(bootstrap(html), {
          origin,
          page: app.origin + route,
          revision: createHash('sha256').update(document).digest('hex'),
          serverVersion: version,
        });
        assert.match(
          html,
          /<script type="module" src="\/__humagent\/assets\/[^"]+"><\/script>/,
        );
        assert.ok(!html.includes(key));
        assert.match(html, /<p>Café<\/p>/);
      }
      assert.equal(calls.at(-1)?.route, route);
    }
    for (const destination of ['document', 'iframe', 'empty']) {
      const response = await fetch(origin + '/missing', {
        headers: { 'sec-fetch-dest': destination },
      });
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('content-security-policy'), policy);
      if (destination === 'empty')
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), document);
      else
        assert.equal(
          bootstrap(await response.text()).page,
          app.origin + '/missing',
        );
    }
    const head = await fetch(origin + route, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(document.length));
    assert.equal(await head.text(), '');
    const compressed = await fetch(origin + '/compressed');
    assert.equal(compressed.headers.get('content-encoding'), null);
    assert.equal(
      bootstrap(await compressed.text()).page,
      app.origin + '/compressed',
    );
    const oversized = await fetch(origin + '/oversized');
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).error, 'TOO_LARGE');
    const legacy = await fetch(origin + '/legacy-charset');
    const legacyHtml = await legacy.text();
    assert.match(legacy.headers.get('content-type')!, /charset=utf-8/);
    assert.match(legacyHtml, /<p>Café €<\/p>/);
    assert.equal(
      bootstrap(legacyHtml).revision,
      createHash('sha256').update(legacyDocument).digest('hex'),
    );
    const legacyFetch = await fetch(origin + '/legacy-charset', {
      headers: { 'sec-fetch-dest': 'empty' },
    });
    assert.match(legacyFetch.headers.get('content-type')!, /windows-1252/);
    assert.deepEqual(
      Buffer.from(await legacyFetch.arrayBuffer()),
      legacyDocument,
    );
    const local = await fetch(origin + '/local', { redirect: 'manual' });
    assert.equal(local.status, 302);
    assert.equal(
      local.headers.get('location'),
      origin + '/editor?name=a%2Fb#main',
    );
    await local.text();
    const foreign = await fetch(origin + '/foreign');
    assert.equal(foreign.status, 502);
    assert.equal((await foreign.json()).error, 'UPSTREAM_REDIRECT');
    const created = await fetch(origin + '/created');
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('location'), other.origin + '/resource');
    assert.equal(await created.text(), 'Created');
    assert.equal(foreignHits, 0);

    const credentials = {
      authorization: 'Bearer ' + record.token,
      [OWNER_KEY_HEADER]: key,
    };
    const cookie = 'app=value; theme=dark';
    const echo = await fetch(origin + '/echo', {
      method: 'PATCH',
      headers: { ...credentials, cookie, origin },
      body: 'streamed request body',
    });
    assert.equal(await echo.text(), 'PATCH\nstreamed request body');
    const httpHeaders = calls.at(-1)!.headers;
    assert.equal(httpHeaders.host, new URL(app.origin).host);
    assert.equal(httpHeaders.origin, app.origin);
    assert.equal(httpHeaders.cookie, cookie);
    for (const name of Object.keys(credentials))
      assert.equal(httpHeaders[name], undefined);

    const upgrade = {
      ...credentials,
      cookie,
      connection: 'Upgrade',
      upgrade: 'websocket',
      origin,
      'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'sec-websocket-protocol':
        'app, ' + LIVE_PROTOCOL + ', ' + LIVE_KEY_PREFIX + key,
    };
    const handshake = await rawResponse(origin, '/socket?channel=app', upgrade);
    assert.equal(handshake.statusCode, 101);
    assert.deepEqual(handshake.headers['set-cookie'], ['socket=open; Path=/']);
    assert.equal(calls.at(-1)?.route, '/socket?channel=app');
    const wsHeaders = calls.at(-1)!.headers;
    assert.equal(wsHeaders.host, new URL(app.origin).host);
    assert.equal(wsHeaders.origin, app.origin);
    assert.equal(wsHeaders.cookie, cookie);
    assert.equal(wsHeaders['sec-websocket-protocol'], 'app');
    for (const name of Object.keys(credentials))
      assert.equal(wsHeaders[name], undefined);

    for (const authorization of ['Basic dXNlcjpwYXNz', 'Bearer app-token']) {
      const reply = await fetch(origin + '/echo', {
        headers: { authorization },
      });
      assert.equal(await reply.text(), 'GET\n');
      assert.equal(calls.at(-1)!.headers.authorization, authorization);
      assert.equal(
        await rawStatus(origin, '/socket', { ...upgrade, authorization }),
        101,
      );
      assert.equal(calls.at(-1)!.headers.authorization, authorization);
    }

    // The fixed host and port confine the proxy. File segment rules do not apply.
    for (const target of ['/nested/%2e%2e/route', '/x%2fy', '/x%5cy']) {
      assert.equal(await rawStatus(origin, target), 200, target);
      assert.equal(calls.at(-1)?.route, target);
      assert.equal(await rawStatus(origin, target, upgrade), 101, target);
      assert.equal(calls.at(-1)?.route, target);
    }

    const requests = calls.length;
    for (const [target, status] of [
      ['http://localhost/other', 400],
      ['//' + new URL(other.origin).host, 400],
      ['/%zz', 400],
      ['/__humagent/elsewhere', 404],
      ['/%5f_humagent/elsewhere', 404],
    ] as const) {
      assert.equal(await rawStatus(origin, target), status, target);
      assert.equal(await rawStatus(origin, target, upgrade), status, target);
    }
    assert.equal(
      await rawStatus(origin, '/socket', { ...upgrade, origin: other.origin }),
      403,
    );
    assert.equal(
      (
        await post(origin, 'view', '{}', {
          authorization: credentials.authorization,
        })
      ).status,
      401,
    );
    assert.equal((await client.view({})).session.ended, false);
    assert.equal(
      await upgradeStatus(origin, LIVE_PROTOCOL + ', ' + LIVE_KEY_PREFIX + key),
      101,
    );
    assert.equal(calls.length, requests);
    assert.equal(foreignHits, 0);

    // A `localhost` app that binds only IPv6 answers on `::1`.
    // It receives the configured name and port, and the session keeps `127.0.0.1`.
    const ipv6Start = (
      await server.run(ipv6.origin + '/start', '--no-wait', '--no-open')
    ).value;
    assert.equal(
      ipv6Start.source.value,
      ipv6.origin.replace('localhost', '127.0.0.1') + '/',
    );
    const ipv6Origin = new URL(ipv6Start.url).origin;
    const ipv6Reply = await fetch(ipv6Origin + '/start', {
      headers: { 'sec-fetch-dest': 'empty' },
    });
    assert.equal(await ipv6Reply.text(), 'IPv6 app');
    assert.equal(
      await rawStatus(ipv6Origin, '/socket', {
        ...upgrade,
        origin: ipv6Origin,
      }),
      101,
    );
    assert.deepEqual(
      ipv6Calls.map(({ route }) => route),
      ['/start', '/socket'],
    );
    for (const { headers } of ipv6Calls)
      assert.equal(headers.host, new URL(ipv6.origin).host);
    assert.equal(ipv6Calls[1]!.headers.origin, ipv6.origin);
  } finally {
    await server.stop();
    await app.close();
    await ipv6.close();
    await other.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test(
  'app streams flush their headers and survive the initial upstream timeout',
  { timeout: 24000 },
  async () => {
    const home = fixture('app-events');
    const server = cliRunner(home);
    const streams = new Map<string, http.ServerResponse>();
    const app = await loopback((request, response) => {
      const route = request.url ?? '';
      streams.set(route, response);
      response.writeHead(200, {
        'content-type':
          route === '/events' ? 'text/event-stream' : 'application/x-ndjson',
      });
      response.flushHeaders();
    });
    const abort = new AbortController();
    try {
      const opened = (await server.run(app.origin, '--no-wait', '--no-open'))
        .value;
      const { origin } = new URL(opened.url);
      const signal = AbortSignal.any([
        abort.signal,
        AbortSignal.timeout(22000),
      ]);
      const stream = await fetch(origin + '/events', { signal });
      assert.equal(stream.headers.get('content-type'), 'text/event-stream');
      const events = streams.get('/events');
      assert.ok(events && !events.destroyed && events.writableLength === 0);
      assert.ok(stream.body);
      const reader = stream.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      events.write('data: first\n\n');
      assert.equal((await reader.read()).value, 'data: first\n\n');
      // A streamed fetch that pauses after its headers is not an event stream.
      const pending = fetch(origin + '/download', { signal });
      await until(() => streams.has('/download'), 'App must receive /download');
      const chunks = streams.get('/download')!;
      chunks.write('{"part":1}\n');
      const download = await pending;
      assert.ok(download.body);
      const downloadReader = download.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      assert.equal((await downloadReader.read()).value, '{"part":1}\n');
      await delay(15_150);
      assert.equal(events.destroyed, false);
      assert.equal(chunks.destroyed, false);
      events.end('data: second\n\n');
      assert.equal((await reader.read()).value, 'data: second\n\n');
      assert.equal((await reader.read()).done, true);
      chunks.end('{"part":2}\n');
      assert.equal((await downloadReader.read()).value, '{"part":2}\n');
      assert.equal((await downloadReader.read()).done, true);
    } finally {
      abort.abort();
      for (const response of streams.values()) response.end();
      await server.stop();
      await app.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  },
);

test('Send marks known misses from compact lookups and leaves stale or incomplete results unknown', async () => {
  const root = fixture('send-lookup');
  const server = cliRunner(path.join(root, 'state'));
  const source = sourceFixture(root);
  try {
    const open = (await server.run(source, '--no-wait', '--no-open')).value;
    const { client: owner } = ownerClient(open);
    const agent = agentClient(server.record());
    const revision = 'current-document';
    const review = sampleReview(source, 'recorded-revision');
    const { reviewId: current } = await owner.saveDraft({ review });
    const { reviewId: unresolved } = await owner.saveDraft({ review });
    const { reviewId: edited } = await owner.saveDraft({ review, key: 'edit' });
    await owner.saveDraft({
      review: { ...review, targets: [{ id: 'replacement' }] },
      key: 'edit',
    });
    const { reviewId: stale } = await owner.saveDraft({ review });
    const { reviewId: outOfRange } = await owner.saveDraft({ review });
    const partialReview = {
      ...review,
      targets: [...review.targets, { id: 'unknown' }],
    };
    const { reviewId: partial } = await owner.saveDraft({
      review: partialReview,
    });
    const { reviewId: absent } = await owner.saveDraft({ review });
    const { reviewId: held } = await owner.saveDraft({ review });
    const offPage = {
      ...review,
      context: { ...review.context, page: '/other.html' },
    };
    const { reviewId: offPageId } = await owner.saveDraft({ review: offPage });

    const waiting = agent.wait({ source })[Symbol.asyncIterator]();
    assert.equal((await waiting.next()).value?.event, 'opened');
    const entry = {
      draftVersion: 1,
      revision: review.context.revision,
      unresolved: [],
    };
    const sent = await owner.send({
      revision,
      checked: [
        offPageId,
        absent,
        partial,
        outOfRange,
        stale,
        edited,
        unresolved,
        current,
      ],
      resolution: {
        page: source,
        revision,
        reviews: {
          [current]: entry,
          [unresolved]: { ...entry, unresolved: [0] },
          [edited]: { ...entry, unresolved: [0] },
          [stale]: { ...entry, revision: 'old', unresolved: [0] },
          [outOfRange]: { ...entry, unresolved: [0, 1] },
          [partial]: { ...entry, partial: true, unresolved: [0] },
          [held]: entry,
          [offPageId]: { ...entry, unresolved: [0] },
        },
      },
    });
    assert.deepEqual(
      sent.session.pending.map(({ id }) => id),
      [held],
    );
    const next = await waiting.next();
    assert.ok(!next.done);
    const frame = next.value;
    assert.ok(
      frame?.event === 'result' &&
        'status' in frame.result &&
        frame.result.status === 'feedback',
    );
    assert.deepEqual(
      frame.result.feedback[0].reviews.map(({ id, targets }) => ({
        id,
        targets,
      })),
      [
        { id: current, targets: review.targets },
        { id: unresolved, targets: [{ ...review.targets[0], found: false }] },
        { id: edited, targets: [{ id: 'replacement' }] },
        { id: stale, targets: review.targets },
        { id: outOfRange, targets: review.targets },
        {
          id: partial,
          targets: [
            { ...review.targets[0], found: false },
            partialReview.targets[1],
          ],
        },
        { id: absent, targets: review.targets },
        { id: offPageId, targets: offPage.targets },
      ],
    );
    assert.equal((await waiting.next()).done, true);
    assert.ok(
      frame.result.feedback[0].reviews.every(
        ({ context }) => context.revision === 'recorded-revision',
      ),
    );
    await assert.rejects(
      () => owner.removeDraft({ id: current }),
      guard('NOT_FOUND'),
    );
    await assert.rejects(
      () => agent.removeDraft({ id: held }),
      guard('FORBIDDEN'),
    );
    const { reviewId: oldDocument } = await owner.saveDraft({ review });
    const second = await owner.send({
      revision,
      checked: [oldDocument],
      resolution: {
        page: source,
        revision: 'previous-document',
        reviews: { [oldDocument]: { ...entry, unresolved: [0] } },
      },
    });
    assert.deepEqual(second.session.sent.at(-1)?.targets, review.targets);
    await owner.removeDraft({ id: held });
    assert.deepEqual((await owner.view({})).session.pending, []);
  } finally {
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wait ownership is checked before side effects and released on disconnect', async () => {
  const root = fixture('wait');
  const home = path.join(root, 'state');
  const server = cliRunner(home);
  const source = sourceFixture(root);
  const abort = new AbortController();
  const snapshots: SnapshotMessage[] = [];
  let socket: InstanceType<typeof Socket> | undefined;
  try {
    const open = (await server.run('wait', source, '--no-wait', '--no-open'))
      .value;
    const { client: owner } = ownerClient(open);
    let agent = agentClient(server.record());
    const snapshot = await owner.saveDraft({ review: sampleReview(source) });
    const stored = path.join(home, 'sessions', open.session + '.json');
    const savedJson = fs.readFileSync(stored, 'utf8');
    socket = connectOwner(open, (message) => {
      if (message.event === 'snapshot') snapshots.push(message);
    });
    const idle = await nextActivity(snapshots, 'idle', false);
    assert.equal(idle.version, snapshot.version);
    assert.equal(idle.session.hasUnfinishedFeedback, false);
    assert.deepEqual(idle.session, snapshot.session);
    assert.deepEqual(await owner.view({}), {
      version: snapshot.version,
      session: snapshot.session,
    });
    const revision = snapshot.session.pending[0].context.revision;
    await assert.rejects(
      () => owner.send({ revision, checked: [snapshot.reviewId] }),
      guard('AGENT_UNAVAILABLE'),
    );
    const waiting = agent
      .wait({ source }, { signal: abort.signal })
      [Symbol.asyncIterator]();
    assert.equal((await waiting.next()).value?.event, 'opened');
    assert.equal(
      (await nextActivity(snapshots, 'connected', true)).version,
      idle.version,
    );
    await assert.rejects(
      () =>
        opened(agent.wait({ source, openOnly: true, done: 'wrong-receipt' })),
      guard('STALE_RECEIPT'),
    );
    await assert.rejects(
      () => Array.fromAsync(agent.wait({ source })),
      guard('LISTENER_ACTIVE'),
    );
    abort.abort();
    await assert.rejects(() => waiting.next(), { name: 'AbortError' });
    const disconnected = await nextActivity(snapshots, 'idle', false);
    assert.equal(disconnected.version, idle.version);
    assert.deepEqual(disconnected.session, idle.session);
    assert.equal(fs.readFileSync(stored, 'utf8'), savedJson);
    await assert.rejects(
      () => owner.send({ revision, checked: [snapshot.reviewId] }),
      guard('AGENT_UNAVAILABLE'),
    );

    const waitingAgain = agent.wait({ source })[Symbol.asyncIterator]();
    assert.equal((await waitingAgain.next()).value?.event, 'opened');
    await nextActivity(snapshots, 'connected', true);
    const instruction = 'Review the page.';
    await owner.setInstruction({ instruction });
    await nextActivity(snapshots, 'connected', true);
    const sent = await owner.send({ revision, checked: [] });
    assert.equal(sent.session.hasUnfinishedFeedback, true);
    assert.deepEqual(Object.keys(sent).sort(), [
      'feedback',
      'session',
      'version',
    ]);
    assert.equal(
      (await nextActivity(snapshots, 'sent', true)).version,
      sent.version,
    );
    const working = await nextActivity(snapshots, 'working', true);
    assert.equal(working.version, sent.version + 1);
    assert.equal(working.session.hasUnfinishedFeedback, true);
    assert.deepEqual(working.session.sent, []);
    const delivered = (await waitingAgain.next()).value;
    assert.ok(
      delivered?.event === 'result' &&
        'status' in delivered.result &&
        delivered.result.status === 'feedback',
    );
    assert.deepEqual(delivered.result.feedback[0].reviews, []);
    assert.equal(delivered.result.feedback[0].instruction, instruction);
    assert.equal((await waitingAgain.next()).done, true);

    await server.stop();
    const reopened = (
      await server.run('wait', source, '--no-wait', '--no-open')
    ).value;
    assert.equal(reopened.session, open.session);
    agent = agentClient(server.record());
    socket = connectOwner(reopened, (message) => {
      if (message.event === 'snapshot') snapshots.push(message);
    });
    const recovered = await nextActivity(snapshots, 'sent', true);
    assert.equal(recovered.version, working.version);
    assert.deepEqual(recovered.session, working.session);
    const second = await ownerClient(reopened).client.send({
      revision,
      checked: [snapshot.reviewId],
    });
    assert.equal(
      (await nextActivity(snapshots, 'sent', true)).version,
      second.version,
    );
    const next = agent.wait({ source })[Symbol.asyncIterator]();
    assert.equal((await next.next()).value?.event, 'opened');
    assert.equal(
      (await nextActivity(snapshots, 'sent', true)).version,
      second.version,
    );
    const retaken = await nextActivity(snapshots, 'working', true);
    assert.equal(retaken.version, second.version + 1);
    const frame = (await next.next()).value;
    assert.ok(
      frame?.event === 'result' &&
        'status' in frame.result &&
        frame.result.status === 'feedback',
    );
    assert.equal(frame.result.feedback[1].reviews[0].id, snapshot.reviewId);
    const receipt = frame.result.receipt;
    const pending = agent
      .wait({ source, done: receipt })
      [Symbol.asyncIterator]();
    assert.equal((await pending.next()).value?.event, 'opened');
    const completed = await nextActivity(snapshots, 'idle', false);
    assert.equal(completed.version, retaken.version + 1);
    assert.equal(completed.session.hasUnfinishedFeedback, false);
    assert.deepEqual(completed.session.sent, []);
    assert.equal(
      (await nextActivity(snapshots, 'connected', true)).version,
      completed.version,
    );
    await assert.rejects(
      () => opened(agent.wait({ source, done: receipt, openOnly: true })),
      guard('LISTENER_ACTIVE'),
    );
    const ended = await agent.end({ session: open.session });
    assert.equal(ended.id, open.session);
    assert.equal(ended.ended, true);
    assert.equal(ended.agent, 'idle');
    const final = await nextActivity(snapshots, 'idle', false);
    assert.equal(final.version, completed.version + 1);
    assert.equal(final.session.ended, true);
    assert.equal(final.session.hasUnfinishedFeedback, false);
    assert.deepEqual((await pending.next()).value, {
      event: 'result',
      result: { status: 'ended', session: open.session },
    });
    await assert.rejects(() => rawStatus(new URL(reopened.url).origin, '/'), {
      code: 'ECONNREFUSED',
    });
  } finally {
    abort.abort();
    socket?.close();
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  'a running server expires idle empty sessions and protects saved input',
  { timeout: 15000 },
  async () => {
    const root = fixture('idle');
    const home = path.join(root, 'state');
    const clock = path.join(root, 'clock');
    const initial = Date.now();
    const idleLimit = 3 * 24 * 60 * 60 * 1000;
    const advance = (time: number) => {
      fs.writeFileSync(clock + '.next', String(time));
      fs.renameSync(clock + '.next', clock);
    };
    advance(initial);
    const preload = [
      "import { readFileSync } from 'node:fs';",
      'Date.now = () => Number(readFileSync(' +
        JSON.stringify(clock) +
        ", 'utf8'));",
      'const interval = globalThis.setInterval;',
      'globalThis.setInterval = (run, ms, ...args) => interval(run, ms === 60_000 ? 20 : ms, ...args);',
    ].join('\n');
    const server = cliRunner(home);
    const child = spawn(
      process.execPath,
      [
        '--import',
        'data:text/javascript,' + encodeURIComponent(preload),
        cli,
        'server',
        '--home',
        home,
      ],
      { stdio: 'ignore' },
    );
    const exited = once(child, 'exit');
    try {
      await until(
        () =>
          fs.existsSync(path.join(home, 'server.json')) &&
          server.record().origin !== undefined,
        'The built server must start',
      );
      const agent = agentClient(server.record());
      const sources = ['empty', 'draft', 'instruction', 'feedback'].map(
        (name) => sourceFixture(root, name + '.html'),
      );
      const [empty, draft, instruction, feedback] = await Promise.all(
        sources.map((source) => opened(agent.wait({ source, openOnly: true }))),
      );
      const aged = ownerClient(empty!);
      assert.equal((await fetch(aged.origin)).status, 200);
      await ownerClient(draft!).client.saveDraft({
        review: sampleReview(sources[1]!),
      });
      await ownerClient(instruction!).client.setInstruction({
        instruction: 'Keep this instruction',
      });
      const sent = ownerClient(feedback!).client;
      const saved = await sent.saveDraft({ review: sampleReview(sources[3]!) });
      const receiving = agent
        .wait({ source: sources[3]! }, { signal: AbortSignal.timeout(8000) })
        [Symbol.asyncIterator]();
      assert.equal((await receiving.next()).value?.event, 'opened');
      await sent.send({ revision: 'revision', checked: [saved.reviewId] });
      assert.equal((await receiving.next()).value?.event, 'result');
      assert.equal((await receiving.next()).done, true);

      advance(initial + idleLimit - 1);
      const pending = agent
        .wait({ source: sources[0]! }, { signal: AbortSignal.timeout(8000) })
        [Symbol.asyncIterator]();
      assert.equal((await pending.next()).value?.event, 'opened');
      await delay(60);
      const before = await agent.status({ session: empty!.session });
      assert.ok('agent' in before && before.agent === 'connected');
      assert.ok(
        fs.existsSync(path.join(home, 'sessions', empty!.session + '.json')),
      );
      advance(initial + idleLimit);
      assert.deepEqual((await pending.next()).value, {
        event: 'result',
        result: { status: 'ended', session: empty!.session },
      });
      assert.equal((await pending.next()).done, true);
      await assert.rejects(
        () => agent.status({ session: empty!.session }),
        guard('NOT_FOUND'),
      );
      const protectedIds = [
        draft!.session,
        instruction!.session,
        feedback!.session,
      ].sort();
      assert.deepEqual(
        fs.readdirSync(path.join(home, 'sessions')).sort(),
        protectedIds.map((id) => id + '.json'),
      );
      const remaining = await agent.status({});
      assert.ok('sessions' in remaining);
      assert.deepEqual(
        remaining.sessions.map(({ id }) => id).sort(),
        protectedIds,
      );
      await until(async () => {
        try {
          await (await fetch(aged.origin)).text();
          return false;
        } catch {
          return true;
        }
      }, 'The expired page listener must close');
    } finally {
      try {
        await server.stop();
      } finally {
        child.kill();
        await exited;
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  },
);

const require = createRequire(import.meta.url);
const { WebSocket: Socket } = createRequire(
  require.resolve('@hono/node-ws/package.json'),
)('ws') as {
  WebSocket: new (
    url: string,
    protocols: string[],
    options: { origin: string },
  ) => EventTarget & { close(): void };
};

type SnapshotMessage = Extract<LiveMessage, { event: 'snapshot' }>;

function connectOwner(
  opened: Parameters<typeof ownerClient>[0],
  receive: (message: LiveMessage) => void,
) {
  const { origin, key } = ownerClient(opened);
  const socket = new Socket(
    origin.replace('http:', 'ws:') + LIVE_PATH,
    [LIVE_PROTOCOL, LIVE_KEY_PREFIX + key],
    { origin },
  );
  socket.addEventListener('message', (event) =>
    receive(JSON.parse(String((event as MessageEvent).data))),
  );
  return socket;
}

async function nextActivity(
  snapshots: SnapshotMessage[],
  agent: SnapshotMessage['agent'],
  canSend: boolean,
) {
  await until(() => snapshots.length, `The owner receives ${agent} activity`);
  const snapshot = snapshots.shift()!;
  assert.equal(snapshot.agent, agent);
  assert.equal(snapshot.canSend, canSend);
  return snapshot;
}

for (const executable of ['node', 'bun']) {
  test(
    `a ${executable} server publishes committed versions and a heartbeat on one live path`,
    { timeout: 18000 },
    async () => {
      const root = fixture(`ws-${executable}`);
      const home = path.join(root, 'state');
      const source = sourceFixture(root);
      const server = cliRunner(home, executable);
      let socket: InstanceType<typeof Socket> | undefined;
      try {
        const result = (await server.run(source, '--no-open', '--no-wait'))
          .value;
        const { origin, key, client } = ownerClient(result);
        const started = JSON.parse(
          fs.readFileSync(path.join(home, 'server.log'), 'utf8').trim(),
        );
        assert.equal(started.runtime, executable);
        const messages: LiveMessage[] = [];
        socket = connectOwner(result, (message) => messages.push(message));
        await until(
          () => messages.length > 0,
          'The owner receives a snapshot on connect',
        );
        const first = messages[0];
        assert.ok(first.event === 'snapshot');
        assert.equal(first.serverVersion, version);
        assert.equal(
          bootstrap(await (await fetch(origin + '/')).text()).serverVersion,
          version,
        );
        const agent = agentClient(server.record());
        assert.equal(
          (await opened(agent.wait({ source, openOnly: true }))).viewing,
          true,
        );
        const saved = await client.saveDraft({ review: sampleReview(source) });
        await until(
          () =>
            messages.some(
              (message) =>
                message.event === 'snapshot' &&
                message.version === saved.version,
            ),
          'A commit must publish its version',
        );
        const record = JSON.parse(
          fs.readFileSync(
            path.join(home, 'sessions', result.session + '.json'),
            'utf8',
          ),
        );
        assert.equal(record.session.version, saved.version);
        const received = messages.find(
          (message) =>
            message.event === 'snapshot' && message.version === saved.version,
        );
        assert.ok(received?.event === 'snapshot');
        assert.equal(received.session.pending[0].id, saved.reviewId);
        assert.equal(received.serverVersion, version);
        assert.ok(!JSON.stringify(messages).includes(key));
        // Keep the check longer than one server heartbeat interval.
        const timeout = AbortSignal.timeout(6500);
        while (
          !timeout.aborted &&
          !messages.some((message) => message.event === 'heartbeat')
        )
          await new Promise((resolve) => setTimeout(resolve, 50));
        assert.ok(messages.some((message) => message.event === 'heartbeat'));
        socket.close();
        await until(
          async () =>
            !(await opened(agent.wait({ source, openOnly: true }))).viewing,
          'A closed owner socket releases presence',
        );
      } finally {
        socket?.close();
        await server.stop();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
