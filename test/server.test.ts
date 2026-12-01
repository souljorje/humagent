import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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
  opened,
  ownerClient,
  sampleReview,
  sourceFixture,
  until,
} from './fixtures.ts';

const cli = fileURLToPath(new URL('../dist/node/cli.js', import.meta.url));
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

function rawStatus(
  origin: string,
  path: string,
  headers?: http.OutgoingHttpHeaders,
) {
  return new Promise<number>((resolve, reject) => {
    const req = http.get(origin, { path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
  });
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
          agent.wait({ source: 'http://127.0.0.1:1234/', openOnly: true }),
        ),
      guard('INVALID_INPUT'),
    );
  } finally {
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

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
  const server = cliRunner(path.join(root, 'state'));
  const source = sourceFixture(root);
  const abort = new AbortController();
  try {
    const open = (await server.run('wait', source, '--no-wait', '--no-open'))
      .value;
    const { client: owner } = ownerClient(open);
    const agent = agentClient(server.record());
    const snapshot = await owner.saveDraft({ review: sampleReview(source) });
    const revision = snapshot.session.pending[0].context.revision;
    await assert.rejects(
      () => owner.send({ revision, checked: [snapshot.reviewId] }),
      guard('AGENT_UNAVAILABLE'),
    );
    const waiting = agent
      .wait({ source }, { signal: abort.signal })
      [Symbol.asyncIterator]();
    assert.equal((await waiting.next()).value?.event, 'opened');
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
    await until(async () => {
      const state = await agent.status({ session: open.session });
      return 'agent' in state && state.agent === 'idle';
    }, 'Disconnect must release the waiter');
    await assert.rejects(
      () => owner.send({ revision, checked: [snapshot.reviewId] }),
      guard('AGENT_UNAVAILABLE'),
    );

    const next = agent.wait({ source })[Symbol.asyncIterator]();
    assert.equal((await next.next()).value?.event, 'opened');
    await owner.send({ revision, checked: [snapshot.reviewId] });
    const frame = (await next.next()).value;
    assert.ok(
      frame?.event === 'result' &&
        'status' in frame.result &&
        frame.result.status === 'feedback',
    );
    const receipt = frame.result.receipt;
    const pending = agent
      .wait({ source, done: receipt })
      [Symbol.asyncIterator]();
    assert.equal((await pending.next()).value?.event, 'opened');
    await assert.rejects(
      () => opened(agent.wait({ source, done: receipt, openOnly: true })),
      guard('LISTENER_ACTIVE'),
    );
    const ended = await agent.end({ session: open.session });
    assert.equal(ended.id, open.session);
    assert.equal(ended.ended, true);
    assert.equal(ended.agent, 'idle');
    assert.deepEqual((await pending.next()).value, {
      event: 'result',
      result: { status: 'ended', session: open.session },
    });
  } finally {
    abort.abort();
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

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
        socket = new Socket(
          origin.replace('http:', 'ws:') + LIVE_PATH,
          [LIVE_PROTOCOL, LIVE_KEY_PREFIX + key],
          { origin },
        );
        socket.addEventListener('message', (event) =>
          messages.push(JSON.parse(String((event as MessageEvent).data))),
        );
        await until(
          () => messages.length > 0,
          'The owner receives a snapshot on connect',
        );
        assert.equal(messages[0].event, 'snapshot');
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
