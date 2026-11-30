import { afterAll, beforeAll, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

import { createServer } from 'humagent';
import { LIMITS } from 'humagent/feedback';

import { DOCUMENT_LIMIT } from '@/server/pages/documents';
import { safeFile } from '@/server/pages/files';
import { sourceOf } from '@/server/pages/sources';
import { Store } from '@/server/sessions/store';
import type { ObjectValue } from '@/shared/json';

import { fixture } from './fixtures';

const dir = fixture('server');
const root = path.join(dir, 'artifacts');
fs.mkdirSync(root);
let runtime: Awaited<ReturnType<typeof createServer>>;
let sources = 0;

beforeAll(async () => {
  runtime = await createServer({ directory: path.join(dir, 'state') });
});
afterAll(async () => {
  await runtime?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Call a control route in process. The agent credential applies unless `headers` replace it.
 * `body` replaces the JSON text of `data`.
 */
async function call(
  route: string,
  method = 'GET',
  data?: unknown,
  headers: Record<string, string> = {},
  body: BodyInit | undefined = data === undefined
    ? undefined
    : JSON.stringify(data),
) {
  const response = await runtime.app.request(runtime.origin + route, {
    method,
    headers: {
      host: new URL(runtime.origin).host,
      authorization: `Bearer ${runtime.token}`,
      'content-type': 'application/json',
      ...headers,
    },
    ...(body === undefined ? {} : { body }),
  });
  return { status: response.status, data: await response.json() };
}

/** Open a new HTML file. `key` holds the headers that its browser page sends. */
async function open() {
  const source = path.join(root, `source-${++sources}.html`);
  fs.writeFileSync(source, '<!doctype html><h1>Original</h1>');
  const { status, data } = await call('/api/open', 'POST', { source });
  assert.equal(status, 200);
  return {
    source,
    base: `/api/sessions/${data.session}`,
    key: {
      authorization: '',
      'x-humagent-session': new URL(data.url).hash.slice(1),
    },
  };
}

test('control routes refuse foreign origins, missing credentials, session keys outside their session, and unsafe sources', async () => {
  const first = await open();
  const second = await open();
  const status = async (...args: Parameters<typeof call>) =>
    (await call(...args)).status;
  assert.equal(
    await status('/health', 'GET', undefined, {
      origin: 'https://evil.example',
    }),
    403,
  );
  assert.equal(
    await status('/api/sessions', 'GET', undefined, { authorization: '' }),
    401,
  );
  assert.equal(await status(first.base, 'GET', undefined, first.key), 200);
  const head = await runtime.app.request(first.base, {
    method: 'HEAD',
    headers: first.key,
  });
  assert.equal(head.status, 404);
  assert.equal(await head.text(), '');
  assert.equal(
    (await runtime.app.request(first.base, { method: 'HEAD' })).status,
    401,
  );
  // A session key reads its own session only. Agent routes need the agent credential.
  for (const [route, data] of [
    [second.base],
    ['/api/sessions'],
    [`${first.base}/wait`, {}],
    [`${first.base}/complete`, {}],
    // An operation without a rule needs the agent credential too.
    [`${first.base}/unlisted`, {}],
    ['/api/open', { source: second.source }],
  ] as [string, unknown?][])
    assert.equal(
      await status(route, data ? 'POST' : 'GET', data, first.key),
      401,
      route,
    );
  const unknown = first.base + '-missing';
  const operation = first.base + '/unlisted/nested';
  for (const [route, method, message] of [
    [unknown + '/reviews', 'GET', 'Session not found'],
    [operation, 'GET', 'Unknown session operation'],
    [first.base + '/reviews', 'GET', 'Unknown session operation'],
    ['/unlisted', 'GET', 'Not found'],
  ] as const) {
    const result = await call(route, method);
    assert.deepEqual(result, {
      status: 404,
      data: { error: 'NOT_FOUND', message },
    });
  }
  assert.equal(await status(unknown + '/wait', 'POST', {}, first.key), 401);
  assert.equal(await status('/unlisted', 'GET', undefined, first.key), 401);
  assert.equal(
    await status(first.base + '/reviews', 'GET', undefined, first.key),
    404,
  );
  assert.deepEqual((await call(operation, 'GET', undefined, first.key)).data, {
    error: 'UNAUTHORIZED',
    message: 'This operation requires the control token',
  });
  // Built browser code is public. Runtime modules are not.
  const asset = (route: string, headers = {}) =>
    new Promise<number>((resolve, reject) => {
      // A URL would normalize the path before the request.
      const { hostname, port } = new URL(runtime.origin);
      http
        .get({ hostname, port, path: route, headers }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        })
        .on('error', reject);
    });
  // The built page names its browser code.
  const page = await (await fetch(runtime.origin)).text();
  const built = Array.from(
    page.matchAll(/(?:src|href)="(\/__humagent\/[^"]+)"/g),
    ([, route]) => route!,
  );
  assert.ok(built.length >= 3, page);
  for (const route of built) assert.equal(await asset(route), 200, route);
  for (const [route, allow, headStatus] of [
    ['/health', 'GET, HEAD', 200],
    [built[0]!, 'GET, HEAD', 200],
    ['/', 'GET', 405],
  ] as const) {
    const url = runtime.origin + route;
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, headStatus, route);
    assert.equal(await head.text(), '', route);
    const response = await fetch(url, { method: 'DELETE' });
    assert.equal(response.status, 405, route);
    assert.equal(response.headers.get('allow'), allow, route);
    assert.equal((await response.json()).error, 'METHOD');
  }
  for (const [route, expected] of [
    ['/server/server.js', 401],
    ['/__humagent', 401],
    ['/__humagent/../node/server.js', 401],
    ['/__humagent/%2e%2e/node/server.js', 401],
    ['/__humagent/ui/index.html', 404],
  ] as const)
    assert.equal(await asset(route), expected, route);
  assert.equal(await asset(built[0]!, { origin: 'https://evil.example' }), 403);
  for (const source of [
    'https://localhost:3000',
    'http://example.com',
    'http://user:secret@localhost:3000',
    'http://[',
  ])
    assert.equal(await status('/api/open', 'POST', { source }), 400, source);
  assert.deepEqual(
    await call('/api/open', 'POST', {
      source: path.join(root, 'missing.html'),
    }),
    {
      status: 404,
      data: { error: 'NOT_FOUND', message: 'File not found' },
    },
  );

  const failure = spyOn(runtime.store, 'list');
  try {
    const expected = {
      status: 500,
      data: { error: 'ERROR', message: 'Request failed' },
    };
    for (const thrown of [
      new Error('private storage detail'),
      'private value',
    ]) {
      failure.mockImplementation(() => {
        throw thrown;
      });
      assert.deepEqual(await call('/api/sessions'), expected);
    }
    const response = await fetch(runtime.origin + '/api/sessions', {
      headers: { authorization: 'Bearer ' + runtime.token },
    });
    assert.deepEqual(
      { status: response.status, data: await response.json() },
      expected,
    );
  } finally {
    failure.mockRestore();
  }
});

test('the server refuses a stale revision and a receipt from another session', async () => {
  const first = await open();
  const second = await open();
  const { revision } = (await call(first.base)).data;
  const waitPath = first.base + '/wait';
  const waitRequest = {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + runtime.token,
      'content-type': 'application/json',
    },
    body: '{}',
  };
  const aborted = await runtime.app.request(waitPath, {
    ...waitRequest,
    signal: AbortSignal.abort(),
  });
  try {
    assert.equal((await call(first.base)).data.agent, 'idle');
    assert.deepEqual(await aborted.json(), { status: 'interrupted' });
  } finally {
    if (!aborted.bodyUsed) await aborted.body?.cancel();
  }

  // Disconnect after the heartbeat on a real connection.
  const disconnect = new AbortController();
  const connected = await fetch(runtime.origin + waitPath, {
    ...waitRequest,
    signal: disconnect.signal,
  });
  assert.equal(connected.status, 200);
  try {
    const heartbeat = await connected.body!.getReader().read();
    assert.equal(Buffer.from(heartbeat.value!).toString(), ' ');
    assert.deepEqual(await call(waitPath, 'POST', {}), {
      status: 409,
      data: {
        error: 'LISTENER_ACTIVE',
        message: 'Another agent is already waiting',
      },
    });
  } finally {
    disconnect.abort();
  }
  for (
    let attempt = 0;
    (await call(first.base)).data.agent !== 'idle';
    attempt++
  ) {
    assert.ok(attempt < 200, 'Disconnect must release the waiter');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  // A failure after registration still arrives as JSON in the 200 response.
  const late = await runtime.app.request(waitPath, waitRequest);
  const failure = spyOn(runtime.store, 'take').mockImplementation(() => {
    throw new Error('private delivery detail');
  });
  try {
    await call(first.base + '/instruction', 'PUT', {
      instruction: 'Check this',
    });
    assert.equal(late.status, 200);
    assert.deepEqual(await late.json(), {
      error: 'ERROR',
      message: 'Request failed',
    });
  } finally {
    failure.mockRestore();
  }

  const pending = await runtime.app.request(waitPath, waitRequest);
  const send = () => call(`${first.base}/send`, 'POST', { revision });
  assert.equal((await send()).status, 200);
  const batch = await pending.json();
  assert.equal(batch.status, 'feedback');
  assert.deepEqual(batch.source, { kind: 'file', value: first.source });
  assert.equal(batch.feedback[0].revision, revision);

  const ack = (base: string) =>
    call(`${base}/complete`, 'POST', { receipt: batch.receipt });
  assert.equal((await ack(second.base)).data.error, 'STALE_RECEIPT');
  const reviews = `${first.base}/reviews`;
  const save = (revision: string) =>
    call(reviews, 'POST', {
      revision,
      key: 'options',
      review: { kind: 'form', data: {} },
    });
  const { reviewId } = (await save(revision)).data;
  fs.writeFileSync(first.source, '<!doctype html><h1>Changed</h1>');
  await call(`${first.base}/instruction`, 'PUT', {
    instruction: 'Sent too late',
  });
  assert.equal((await send()).data.error, 'STALE_REVISION');
  const next = (await call(first.base)).data.revision;
  assert.equal((await save(next)).data.reviewId, reviewId);
  assert.equal(
    (await call(`${reviews}/${reviewId}?revision=${revision}`, 'DELETE')).data
      .error,
    'STALE_REVISION',
  );
  assert.equal(
    (await call(`${reviews}/${reviewId}?revision=${next}`, 'DELETE')).status,
    200,
  );
  assert.equal((await ack(first.base)).status, 200);
});

test('file serving refuses non-HTML sources, hidden files, traversal, and symlink escapes', async () => {
  const page = path.join(root, 'page.html');
  fs.writeFileSync(page, '<!doctype html><h1>Page</h1>');
  assert.equal(await safeFile(root, '/page.html'), page);
  fs.writeFileSync(path.join(root, 'app.js'), 'window.works = true;');
  await assert.rejects(() => sourceOf(path.join(root, 'app.js')), /HTML/);
  fs.writeFileSync(path.join(root, '.secret'), 'no');
  fs.writeFileSync(path.join(dir, 'outside.txt'), 'no');
  fs.symlinkSync(path.join(dir, 'outside.txt'), path.join(root, 'escape.txt'));
  for (const request of ['/.secret', '/%2e%2e/outside.txt', '/escape.txt'])
    await assert.rejects(
      () => safeFile(root, request),
      { status: 403 },
      request,
    );
  await assert.rejects(() => safeFile(root, '/missing.css'), { status: 404 });

  const { base } = await open();
  const { page: frame } = (await call(base)).data;
  const failure = spyOn(fs.promises, 'readFile').mockImplementation(
    async () => {
      throw Object.assign(new Error('File access failed'), { code: 'EACCES' });
    },
  );
  try {
    const page = await fetch(frame.frameUrl);
    assert.equal(page.status, 502);
    assert.equal(await page.text(), 'File access failed');
    const asset = '/__humagent/assets/unreadable.js';
    const pageAsset = await fetch(frame.origin + asset);
    assert.equal(pageAsset.status, 404);
    assert.equal(await pageAsset.text(), 'Not found');
    const controlAsset = await fetch(runtime.origin + asset);
    assert.equal(controlAsset.status, 500);
    assert.deepEqual(await controlAsset.json(), {
      error: 'ERROR',
      message: 'Request failed',
    });
  } finally {
    failure.mockRestore();
  }
});

test('the app proxy keeps its fixed destination', async () => {
  const compressed = gzipSync(Buffer.alloc(DOCUMENT_LIMIT + 1));
  const listen = async (text: string) => {
    const server = http.createServer((request, response) => {
      if (request.url === '/unavailable') {
        request.socket.destroy();
        return;
      }
      response.setHeader('content-type', 'text/html');
      if (request.url === '/compressed') {
        response.setHeader('content-encoding', 'gzip').end(compressed);
        return;
      }
      response.end(text);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    return server;
  };
  const portOf = (server: http.Server) =>
    (server.address() as AddressInfo).port;
  const app = await listen('app');
  const other = await listen('other');
  try {
    const upstream = await call('/api/open', 'POST', {
      source: `http://127.0.0.1:${portOf(app)}/unavailable`,
    });
    assert.deepEqual(upstream, {
      status: 502,
      data: {
        error: 'UPSTREAM',
        message: 'Could not reach the local application',
      },
    });
    const { data } = await call('/api/open', 'POST', {
      source: `http://127.0.0.1:${portOf(app)}/`,
    });
    const { page } = (await call(`/api/sessions/${data.session}`)).data;
    const oversized = await call('/api/open', 'POST', {
      source: `http://127.0.0.1:${portOf(app)}/compressed`,
    });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.data.error, 'TOO_LARGE');
    const proxied = await fetch(page.origin + '/compressed', {
      headers: { 'sec-fetch-dest': 'iframe' },
    });
    assert.equal(proxied.status, 502);
    assert.equal(proxied.headers.get('content-type'), 'text/plain');
    await proxied.text();
    const { hostname, port } = new URL(page.frameUrl);
    // A URL would normalize the path before the request.
    const status = (path: string) =>
      new Promise<number>((resolve, reject) => {
        http
          .get({ hostname, port, path }, (response) => {
            response.resume();
            resolve(response.statusCode!);
          })
          .on('error', reject);
      });
    assert.equal(await status('/path'), 200);
    for (const path of ['//', '/..//', '/a/../..//'])
      assert.equal(
        await status(`${path}127.0.0.1:${portOf(other)}/`),
        400,
        path,
      );
  } finally {
    app.close();
    other.close();
  }
});

function chunked(body: string) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const bytes = Buffer.from(body);
      for (let offset = 0; offset < bytes.length; offset += 127)
        controller.enqueue(bytes.subarray(offset, offset + 127));
      controller.close();
    },
  });
}

test('JSON requests enforce content type, syntax, object shape, review rules, and the byte limit', async () => {
  const error = async (...args: Parameters<typeof call>) => {
    const { status, data } = await call(...args);
    return `${status} ${data.error}`;
  };
  for (const type of [
    'text/plain',
    'application/json-seq',
    'application/json, application/json',
    'application/json; charset=utf-8, text/plain',
    'application/json; charset',
    'application/json; label="unterminated',
  ])
    assert.equal(
      await error('/api/open', 'POST', {}, { 'content-type': type }),
      '415 CONTENT_TYPE',
    );
  for (const type of [
    'application/json;',
    'application/json; charset=utf-8;',
    'Application/JSON; charset=UTF-8; label="a,b"; note="c\\"d"',
  ])
    assert.equal(
      await error('/api/open', 'POST', {}, { 'content-type': type }),
      '400 INVALID_INPUT',
    );
  for (const [body, expected] of [
    ['{', '400 INVALID_JSON'],
    ['', '400 INVALID_JSON'],
    ['[]', '400 INVALID_INPUT'],
    ['{"__proto__":{"x":1}}', '400 INVALID_INPUT'],
    ['['.repeat(30) + ']'.repeat(30), '400 INVALID_INPUT'],
  ])
    assert.equal(
      await error('/api/open', 'POST', undefined, {}, body),
      expected,
      body,
    );

  const { base } = await open();
  const { revision } = (await call(base)).data;
  // The server checks the envelope only. The workspace applies the rules of each kind.
  for (const review of [
    { target: { selector: 'h1' }, comment: 'x' },
    { kind: 'Not a kind', target: { selector: 'h1' }, comment: 'x' },
    { kind: 'comment', target: { selector: 'h1' }, comment: 'x', edit: {} },
    { kind: 'comment', comment: ' ' },
    {
      kind: 'comment',
      target: { selector: 'h1' },
      comment: 'a'.repeat(LIMITS.comment + 1),
    },
    { kind: 'comment', target: 'h1', comment: 'x' },
  ])
    assert.equal(
      await error(`${base}/reviews`, 'POST', { revision, review }),
      '400 INVALID_INPUT',
      JSON.stringify(review).slice(0, 80),
    );
  assert.equal((await call(base)).data.pending.length, 0);

  const reviews = `${base}/reviews`;
  const marker = { x: 4, y: 8 };
  const review = { kind: 'flag', comment: 'Flag', target: { id: 'title' } };
  for (const invalid of [
    { review, marker: { x: '4', y: 8 } },
    { review: { kind: 'flag', comment: 'Flag' }, marker },
  ])
    assert.equal(
      await error(reviews, 'POST', { revision, ...invalid }),
      '400 INVALID_INPUT',
    );
  const { reviewId } = (
    await call(reviews, 'POST', { revision, review, marker })
  ).data;
  const edit = `${reviews}/${reviewId}`;
  assert.equal(await error(edit, 'PATCH', { revision }), '400 INVALID_INPUT');
  const edited = await call(edit, 'PATCH', {
    revision,
    comment: ' ',
    data: null,
  });
  assert.deepEqual(edited.data.session.pending[0], {
    review: {
      id: reviewId,
      kind: review.kind,
      data: null,
      target: review.target,
    },
    revision,
    marker,
  });

  // An ended session answers a wait at once, so the wait route can take padded bodies.
  await call(`${base}/end`, 'POST', {});
  const padded = (padding: string) => JSON.stringify({ padding });
  const atLimit = padded(
    'x'.repeat(LIMITS.bodyBytes - Buffer.byteLength(padded('🧪'))) + '🧪',
  );
  assert.equal(Buffer.byteLength(atLimit), LIMITS.bodyBytes);
  const accepted = await call(
    `${base}/wait`,
    'POST',
    undefined,
    {},
    chunked(atLimit),
  );
  assert.equal(accepted.data.status, 'ended');
  // Fewer characters than the limit, but more bytes.
  const tooLarge = padded('🧪'.repeat(LIMITS.bodyBytes / 4));
  assert.ok(tooLarge.length < LIMITS.bodyBytes);
  assert.equal(
    await error(`${base}/wait`, 'POST', undefined, {}, chunked(tooLarge)),
    '413 TOO_LARGE',
  );

  const cancellation = Promise.withResolvers<void>();
  const stalled = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(LIMITS.bodyBytes + 1));
    },
    cancel: () => cancellation.promise,
  });
  try {
    assert.equal(
      await Promise.race([
        error(`${base}/wait`, 'POST', undefined, {}, stalled),
        delay(1000, 'Cancellation delayed the response', { ref: false }),
      ]),
      '413 TOO_LARGE',
    );
  } finally {
    cancellation.resolve();
  }

  const overflow = await fetch(runtime.origin + base + '/wait', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + runtime.token,
      'content-type': 'application/json',
    },
    body: chunked(tooLarge),
  });
  assert.equal(overflow.status, 413);
  assert.equal((await overflow.json()).error, 'TOO_LARGE');
});

test('the store carries a new kind of review without a transport change', async () => {
  const directory = path.join(dir, 'kinds');
  const store = new Store(directory);
  const source = path.join(root, 'kinds.html');
  fs.writeFileSync(source, '<!doctype html><h1>Kinds</h1>');
  const { id } = store.open(await sourceOf(source), 'r1');
  const save = (review: ObjectValue, extra: ObjectValue = {}) =>
    store.addReview(id, { revision: 'r1', review, ...extra });
  // No plugin defines `flag`: a targeted kind without data.
  const flagged = (selector: string) =>
    save({ kind: 'flag', target: { selector } }, { key: 'only' });
  const first = flagged('h1');
  save({ kind: 'comment', comment: 'Second', target: { selector: 'p' } });
  // A keyed replacement keeps the review ID and the list position.
  assert.equal(flagged('h2'), first);
  const expected = [
    { id: first, kind: 'flag', target: { selector: 'h2' } },
    { kind: 'comment', comment: 'Second', target: { selector: 'p' } },
  ];
  assert.partialDeepStrictEqual(
    store.get(id).pending.map((saved) => saved.review),
    expected,
  );
  // Format 4 kept the SDK's marker beside any plugin data.
  const marker = { x: 0, y: 13 };
  const session = store.get(id);
  const file = path.join(directory, 'sessions', `${id}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      format: 4,
      session: {
        ...session,
        pending: session.pending.map((saved, i) => ({
          ...saved,
          local: i === 0 ? { marker, caption: 'Flag' } : { marker },
        })),
      },
    }),
  );
  const restored = new Store(directory);
  const [flag, comment] = restored.get(id).pending;
  assert.deepEqual(flag?.marker, marker);
  assert.deepEqual(flag?.local, { caption: 'Flag' });
  assert.deepEqual(comment?.marker, marker);
  assert.equal(comment?.local, undefined);
  restored.send(id, 'r1');
  const delivered = restored.take(id);
  assert.ok(delivered && delivered.status === 'feedback');
  assert.partialDeepStrictEqual(delivered.feedback[0]!.reviews, expected);
});

test('the server refuses a foreign Host header and a second writer on its state directory', async () => {
  const { host, port } = new URL(runtime.origin);
  const health = (name: string) =>
    new Promise<number>((resolve, reject) =>
      http
        .get(`${runtime.origin}/health`, { headers: { host: name } }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        })
        .on('error', reject),
    );
  assert.equal(await health(host), 200);
  for (const name of [
    'evil.example',
    `localhost:${port}`,
    `evil.example:${port}`,
  ])
    assert.equal(await health(name), 403, name);
  await assert.rejects(
    () => createServer({ directory: path.join(dir, 'state') }),
    /Another server/,
  );
});
