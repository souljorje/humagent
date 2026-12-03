import { afterAll, beforeAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { RpcError } from '@humagent/client/reply';
import {
  LIVE_KEY_PREFIX,
  LIVE_PATH,
  LIVE_PROTOCOL,
  OWNER_KEY_HEADER,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  RPC_PATH,
} from '@humagent/contracts/wire';

import {
  agentClient,
  cli,
  cliRunner,
  fixture,
  loopback,
  opened,
  ownerClient,
  sourceFixture,
} from './fixtures';

const root = fixture('server');
const home = path.join(root, 'home');
const server = cliRunner(home);
let agent: ReturnType<typeof agentClient>;
let main: { origin: string; token: string };

const refused = (code: string) => (error: unknown) =>
  error instanceof RpcError && error.code === code;

const post = (
  origin: string,
  name: string,
  body: string,
  headers: Record<string, string> = {},
) =>
  fetch(`${origin}${RPC_PATH}/${name}`, {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      [PROTOCOL_HEADER]: PROTOCOL_VERSION,
      ...headers,
    },
  });

/** A raw request keeps its path and `Host`. An upgrade resolves on its handshake. */
const raw = (
  origin: string,
  route: string,
  headers?: http.OutgoingHttpHeaders,
) =>
  new Promise<number>((resolve, reject) => {
    const request = http.get(origin, { path: route, headers }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    request.on('error', reject);
  });

const upgrade = (key: string, origin: string, protocols = '') => ({
  connection: 'Upgrade',
  upgrade: 'websocket',
  origin,
  'sec-websocket-version': '13',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
  'sec-websocket-protocol': `${protocols}${LIVE_PROTOCOL}, ${LIVE_KEY_PREFIX}${key}`,
});

async function openOwner(name: string) {
  const source = sourceFixture(root, name);
  const session = await opened(agent.wait({ source, openOnly: true }));
  return { source, session, ...ownerClient(session) };
}

beforeAll(async () => {
  await server.run(sourceFixture(root), '--no-open', '--no-wait');
  main = server.record();
  agent = agentClient(main);
});

afterAll(async () => {
  await server.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('owner operations need the key on the session origin, and agent operations stay on the main origin', async () => {
  const first = await openOwner('first.html');
  const second = await openOwner('second.html');
  const owner = { [OWNER_KEY_HEADER]: first.key };
  const bearer = { authorization: 'Bearer ' + main.token };
  for (const [origin, name, headers, status] of [
    [first.origin, 'view', owner, 200],
    [first.origin, 'view', {}, 401],
    [first.origin, 'view', { [OWNER_KEY_HEADER]: second.key }, 401],
    [first.origin, 'view', bearer, 401],
    [first.origin, 'view', { cookie: 'session=' + first.key }, 401],
    [first.origin, 'view?key=' + first.key, {}, 401],
    [first.origin, 'view/' + first.key, {}, 404],
    [first.origin, 'view', { ...owner, origin: second.origin }, 403],
    [first.origin, 'status', owner, 403],
    [main.origin, 'view', owner, 401],
    [main.origin, 'view', bearer, 403],
    [main.origin, 'status', bearer, 200],
    [main.origin, 'status', { ...bearer, origin: first.origin }, 403],
  ] as const)
    assert.equal(
      (await post(origin, name, '{"json":{}}', headers)).status,
      status,
    );
  for (const [origin, key, from, status] of [
    [first.origin, first.key, first.origin, 101],
    [first.origin, second.key, first.origin, 401],
    [first.origin, first.key, second.origin, 403],
    [main.origin, first.key, main.origin, 404],
  ] as const)
    assert.equal(await raw(origin, LIVE_PATH, upgrade(key, from)), status);

  // The join URL carries the key only in its fragment. No reply repeats it.
  const join = new URL(first.session.url);
  assert.ok(!(join.pathname + join.search).includes(first.key));
  const page = await fetch(join);
  assert.equal(page.headers.get('set-cookie'), null);
  const replies = [
    await page.text(),
    JSON.stringify(await first.client.view({})),
    JSON.stringify(await agent.status({})),
  ];
  for (const reply of replies)
    for (const secret of [first.key, main.token])
      assert.ok(!reply.includes(secret));
});

test('file serving refuses dotfiles, traversal, symlink escapes, and non-HTML sources', async () => {
  const { origin, source } = await openOwner('files.html');
  const folder = path.dirname(source);
  fs.writeFileSync(path.join(folder, 'app.js'), 'window.served = true;');
  fs.writeFileSync(path.join(folder, '.private.txt'), 'hidden');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
  fs.symlinkSync(path.join(root, 'outside.txt'), path.join(folder, 'link.txt'));
  assert.equal(await raw(origin, '/app.js'), 200);
  for (const route of [
    '/.private.txt',
    '/%2Eprivate.txt',
    '/x/../app.js',
    '/x/%2e%2e/app.js',
    '/a%2f..%2fapp.js',
    '/link.txt',
  ])
    assert.equal(await raw(origin, route), 403, route);
  await assert.rejects(
    opened(agent.wait({ source: path.join(folder, 'app.js'), openOnly: true })),
    refused('INVALID_INPUT'),
  );
});

test('requests with a wrong content type, malformed JSON, or an oversized body are refused', async () => {
  const { origin, key } = await openOwner('limits.html');
  const owner = { [OWNER_KEY_HEADER]: key };
  for (const [name, body, headers, status] of [
    ['view', '{}', { 'content-type': 'text/plain' }, 415],
    ['view', '{}', { 'content-type': 'application/jsonx' }, 415],
    ['view', '{"', {}, 400],
    ['saveDraft', '{"json":{"review":{"__proto__":{}}}}', {}, 400],
    [
      'editDraft',
      '{"json":{"id":"draft","draftVersion":1,"patch":{"targets":[]}}}',
      {},
      400,
    ],
    ['setInstruction', '{}'.padEnd(256 * 1024 + 1), {}, 413],
  ] as const)
    assert.equal(
      (await post(origin, name, body, { ...owner, ...headers })).status,
      status,
      name,
    );
});

test('a foreign Host header and a second server on the data folder are refused', async () => {
  const { origin } = await openOwner('host.html');
  assert.equal(await raw(main.origin, '/health', { host: 'localhost' }), 403);
  assert.equal(await raw(origin, '/', { host: 'example.com' }), 403);
  assert.throws(
    () =>
      execFileSync('node', [cli, 'server', '--home', home], {
        stdio: 'pipe',
        timeout: 5000,
      }),
    (error: { stdout: Buffer }) =>
      /Another server owns/.test(String(error.stdout)),
  );
});

test('the app proxy stays on the bound app and keeps Humagent credentials from it', async () => {
  let foreign = 0;
  const other = await loopback((_, response) => {
    foreign++;
    response.end();
  });
  const seen: http.IncomingHttpHeaders[] = [];
  const app = await loopback((request, response) => {
    seen.push(request.headers);
    if (request.url === '/away')
      response.writeHead(302, { location: other.origin + '/' }).end();
    else response.setHeader('content-type', 'text/html').end('<h1>App</h1>');
  });
  app.server.on('upgrade', (request, socket) => {
    seen.push(request.headers);
    const accept = createHash('sha1')
      .update(
        request.headers['sec-websocket-key'] +
          '258EAFA5-E914-47DA-95CA-C5AB0DC85B11',
      )
      .digest('base64');
    socket.end(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n' +
        `Upgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  try {
    const session = await opened(
      agent.wait({ source: app.origin + '/', openOnly: true }),
    );
    const { origin, key } = ownerClient(session);
    const credentials = {
      authorization: 'Bearer ' + main.token,
      [OWNER_KEY_HEADER]: key,
      cookie: 'app=1',
    };
    assert.equal(await raw(origin, '/page', credentials), 200);
    const socket = upgrade(key, origin, 'app, ');
    assert.equal(
      await raw(origin, '/socket', { ...credentials, ...socket }),
      101,
    );
    assert.equal(seen.length, 2);
    for (const headers of seen) {
      assert.equal(headers.host, new URL(app.origin).host);
      assert.equal(headers.cookie, 'app=1');
      assert.equal(headers.authorization, undefined);
      assert.equal(headers[OWNER_KEY_HEADER], undefined);
    }
    assert.equal(seen[1]!['sec-websocket-protocol'], 'app');

    for (const [route, status] of [
      [other.origin + '/', 400],
      ['//' + new URL(other.origin).host + '/', 400],
      ['/__humagent/elsewhere', 404],
    ] as const) {
      assert.equal(await raw(origin, route), status, route);
      assert.equal(await raw(origin, route, socket), status, route);
    }
    const away = await fetch(origin + '/away');
    assert.equal(away.status, 502);
    assert.equal((await away.json()).error, 'UPSTREAM_REDIRECT');
    assert.equal(seen.length, 3);
    assert.equal(foreign, 0);
  } finally {
    await app.close();
    await other.close();
  }
});

test('receipts fence processing and complete only their named work', async () => {
  const { source, session, client } = await openOwner('receipts.html');
  const id = session.session;
  const take = async (attempt: string) => {
    const last = (
      await Array.fromAsync(await agent.wait({ source, attempt }))
    ).at(-1);
    assert.ok(last?.event === 'result' && last.result.status === 'feedback');
    return last.result;
  };
  const sendInstruction = async (instruction: string) => {
    const { session } = await client.setInstruction({ instruction });
    const input = {
      operation: crypto.randomUUID(),
      revision: 'revision',
      checked: [],
      instructionVersion: session.instructionVersion,
    };
    return { input, acceptance: await client.send(input) };
  };
  const complete = async (receipt: string) =>
    Array.fromAsync(
      await agent.wait({ source, done: receipt, openOnly: true }),
    );

  const first = await sendInstruction('First');
  const delivered = await take('initial');
  assert.deepEqual(delivered.feedback[0]?.reviews, []);
  const second = await sendInstruction('Second');
  const repeat = await client.send(first.input);
  assert.equal(repeat.submission, first.acceptance.submission);
  await assert.rejects(
    client.send({ ...first.input, revision: 'other' }),
    refused('OPERATION_CONFLICT'),
  );
  await complete(delivered.receipt);
  const current = await take('initial');
  assert.equal(current.feedback[0]?.id, second.acceptance.submission);
  assert.equal(current.feedback[0]?.instruction, 'Second');

  await agent.transfer({ session: id, attempt: 'initial', to: 'replacement' });
  await assert.rejects(complete(current.receipt), refused('STALE_RECEIPT'));
  await assert.rejects(
    agent.report({
      session: id,
      attempt: 'initial',
      receipt: current.receipt,
      instruction: second.acceptance.submission,
      state: 'failed',
    }),
    refused('STALE_ATTEMPT'),
  );
  const replacement = await take('replacement');
  assert.equal(replacement.feedback[0]?.id, second.acceptance.submission);
  await complete(replacement.receipt);
  assert.deepEqual((await client.view({})).session.progress, {
    total: 2,
    reported: 2,
  });
});
