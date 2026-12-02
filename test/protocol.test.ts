import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toJSONSchema } from 'zod/mini';

import type { TargetInput } from '@/session';

import {
  createClient,
  encodeWaitFrame,
  type Input,
  isOperation,
  OPEN_PATH,
  type OpenedSession,
  operations,
  type Output,
  OWNER_KEY_HEADER,
  RPC_PATH,
  RPC_ROUTE,
  RpcError,
  WAIT_CONTENT_TYPE,
  type WaitFrame,
} from '../dist/node/protocol.js';

const origin = 'http://127.0.0.1:4100';
const agent = { role: 'agent', token: 'control-token' } as const;
const opened: OpenedSession = {
  session: 's1',
  url: `${origin}${OPEN_PATH}#owner-key`,
  viewing: false,
  source: { kind: 'file', value: '/tmp/page.html' },
  note: 'Page ready 👋\n',
};
const early = { event: 'opened', ...opened } as const;
const final = {
  event: 'result',
  result: {
    status: 'feedback',
    source: opened.source,
    session: opened.session,
    receipt: 'r1',
    feedback: [
      {
        id: 'f1',
        revision: '1',
        deliveries: 1,
        reviews: [
          {
            id: 'draft-1',
            tool: 'custom-tool',
            targets: [{ selector: 'h1' }],
            changes: [],
            summary: { title: 'Headline', items: [], comment: 'Shorten it.' },
            context: { page: 'index.html', revision: '1' },
          },
        ],
      },
    ],
  },
} as const satisfies WaitFrame;

function waitResponse(body: BodyInit) {
  return new Response(body, { headers: { 'content-type': WAIT_CONTENT_TYPE } });
}

test('the operation list has strict inputs, roles, and CLI metadata', () => {
  assert.deepEqual(
    Object.entries(operations)
      .filter(([, op]) => op.roles[0] === 'agent')
      .map(([name]) => name),
    ['wait', 'status', 'end', 'clean', 'stop'],
  );
  assert.deepEqual(
    Object.entries(operations)
      .filter(([, op]) => op.roles[0] === 'owner')
      .map(([name]) => name),
    [
      'saveDraft',
      'editDraft',
      'removeDraft',
      'setInstruction',
      'send',
      'endSession',
      'view',
    ],
  );
  assert.equal(RPC_ROUTE, `${RPC_PATH}/:operation`);
  assert.equal(isOperation('wait'), true);
  assert.equal(isOperation('constructor'), false);
  assert.equal(operations.wait.cli.positional.field, 'source');
  assert.equal(operations.status.cli.positional.field, 'session');
  assert.deepEqual(
    operations.wait.cli.flags.map(({ name, field }) => [name, field]),
    [
      ['done', 'done'],
      ['network', 'network'],
      ['no-wait', 'openOnly'],
    ],
  );
  const wait = toJSONSchema(operations.wait.input);
  assert.deepEqual(wait.required, ['source']);
  assert.equal(toJSONSchema(operations.status.input).required, undefined);
  assert.equal(
    typeof wait.properties?.done === 'object' &&
      wait.properties.done.description,
    'Complete this receipt before waiting.',
  );
  assert.equal(operations.end.cli.flags[0].name, 'discard');
  assert.equal(
    operations.wait.input.safeParse({ source: 'index.html', openOnly: true })
      .success,
    true,
  );
  assert.equal(
    operations.wait.input.safeParse({ source: 'index.html', noOpen: true })
      .success,
    false,
  );
  assert.equal(
    operations.end.input.safeParse({ session: 's1', discard: 'true' }).success,
    false,
  );
  assert.equal(
    operations.end.input.safeParse({ session: '../s1' }).success,
    false,
  );
  assert.equal(operations.end.input.safeParse({}).success, false);
  assert.equal(operations.saveDraft.input.safeParse({}).success, false);
  const draft = {
    review: {
      tool: 'custom-tool',
      targets: [{ selector: 'h1', anchor: { quote: 'Headline' } }],
      changes: [{ id: 'a', type: 'custom', target: 0, value: null }],
      summary: { title: 'Headline', items: [] },
      context: { page: 'index.html', revision: '1' },
      data: { nested: [null, 1, false, { custom: 'data' }] },
    },
    marker: { x: 4, y: 8 },
  } as const satisfies Input<'saveDraft'>;
  const ownerInputs = {
    saveDraft: draft,
    setInstruction: { instruction: '' },
    editDraft: {
      id: 'draft-1',
      draftVersion: 1,
      patch: { summary: draft.review.summary },
    },
    removeDraft: { id: 'draft-1' },
    send: { revision: '1', checked: ['draft-1'] },
    view: {},
  };
  for (const [name, fields] of Object.entries(ownerInputs)) {
    assert.ok(isOperation(name));
    assert.equal(operations[name].input.safeParse(fields).success, true);
    assert.equal(
      operations[name].input.safeParse({ ...fields, session: 's2' }).success,
      false,
    );
  }
  assert.deepEqual(operations.saveDraft.input.parse(draft), draft);
  for (const input of [
    { review: {} },
    { ...draft, review: { ...draft.review, targets: [null] } },
    { ...draft, review: { ...draft.review, summary: { title: 'Headline' } } },
    { ...draft, review: { ...draft.review, context: { page: 'index.html' } } },
    {
      ...draft,
      review: {
        ...draft.review,
        changes: [{ id: 'a', type: 'custom', target: 0 }],
      },
    },
    { ...draft, review: { ...draft.review, extra: 'outside the envelope' } },
    {
      ...draft,
      review: {
        ...draft.review,
        changes: [{ id: 'a', type: 'custom', target: 0.5, value: null }],
      },
    },
    { ...draft, marker: { x: 'left', y: 8 } },
    { ...draft, marker: { x: 4 } },
    { ...draft, marker: { x: 4, y: Infinity } },
  ]) {
    assert.equal(operations.saveDraft.input.safeParse(input).success, false);
  }
  assert.equal(
    operations.send.input.safeParse({ revision: '1' }).success,
    false,
  );
  assert.deepEqual(
    operations.send.input.parse({ revision: '1', checked: [] }),
    {
      revision: '1',
      checked: [],
    },
  );
  const page = { page: 'index.html', revision: '1' };
  const entry = { draftVersion: 1, revision: '1', unresolved: [0] } as const;
  const send = {
    revision: '1',
    checked: ['draft-1'],
    resolution: {
      ...page,
      reviews: { 'draft-1': entry },
    },
  } as const satisfies Input<'send'>;
  assert.deepEqual(operations.send.input.parse(send), send);
  const partial = {
    ...send,
    resolution: {
      ...page,
      reviews: { 'draft-1': { ...entry, partial: true } },
    },
  } as const satisfies Input<'send'>;
  assert.deepEqual(operations.send.input.parse(partial), partial);
  for (const [field, invalidTarget] of Object.entries({
    id: { id: 42 },
    selector: { selector: 42 },
    text: { text: 42 },
    anchor: { anchor: 'Headline' },
    'anchor.start': { anchor: { quote: 'x', start: '0' } },
    'anchor.end': { anchor: { quote: 'x', end: '8' } },
    'anchor.negative': { anchor: { quote: 'x', start: -1 } },
    'anchor.fractional': { anchor: { quote: 'x', end: 1.5 } },
    'anchor.quote': { anchor: { quote: 42 } },
    'anchor.missingQuote': { anchor: { prefix: 'Before' } },
    'anchor.prefix': { anchor: { quote: 'x', prefix: 42 } },
    'anchor.suffix': { anchor: { quote: 'x', suffix: 42 } },
    'anchor.extra': { anchor: { quote: 'x', offset: 1 } },
    point: { point: 'page' },
    'point.x': { point: { x: '4', y: 8 } },
    'point.y': { point: { x: 4, y: '8' } },
    'point.extra': { point: { x: 4, y: 8, units: 'page' } },
    locator: { selector: 'h1', locator: 'head' },
    // @ts-expect-error Legacy indexes are excluded from model writes.
    textNode: { selector: 'h1', textNode: 0 } satisfies TargetInput,
    elementKey: {
      selector: 'h1',
      // @ts-expect-error Document handles are excluded from model writes.
      elementKey: 'client-handle',
    } satisfies TargetInput,
    // @ts-expect-error The old text hint is excluded from model writes.
    uniqueText: { selector: 'h1', uniqueText: true } satisfies TargetInput,
    found: { found: true },
  })) {
    const invalid = {
      ...draft,
      review: { ...draft.review, targets: [invalidTarget] },
    };
    assert.equal(
      operations.saveDraft.input.safeParse(invalid).success,
      false,
      field,
    );
  }
  for (const resolution of [
    page,
    { ...page, reviews: [] },
    { ...page, reviews: { '': entry } },
    ...[
      { revision: '1', unresolved: [] },
      { draftVersion: 1, revision: '1' },
      { ...entry, draftVersion: 0 },
      { ...entry, draftVersion: 1.5 },
      { ...entry, revision: '' },
      { ...entry, partial: false },
      { ...entry, unresolved: [1.5] },
      { ...entry, unresolved: [0, 0] },
      { ...entry, unresolved: ['0'] },
      { ...entry, targets: [{ target: { selector: 'h1' }, found: true }] },
    ].map((invalid) => ({
      ...page,
      reviews: { 'draft-1': invalid },
    })),
  ]) {
    assert.equal(
      operations.send.input.safeParse({
        revision: '1',
        checked: ['draft-1'],
        resolution,
      }).success,
      false,
    );
  }
});

test('the built client binds operations and sends owner credentials only in a header', async () => {
  const snapshot: Output<'view'> = {
    version: 2,
    session: {
      id: opened.session,
      title: 'Page',
      createdAt: 1,
      ended: false,
      hasUnfinishedFeedback: false,
      instruction: '',
      source: opened.source,
      pending: [],
      sent: [],
    },
  };
  const signal = new AbortController().signal;
  const client = createClient({
    origin,
    auth: { role: 'owner', key: 'owner-key' },
    async fetch(url, init) {
      assert.equal(url, `${origin}${RPC_PATH}/view`);
      assert.equal(init.method, 'POST');
      assert.equal(init.body, '{}');
      assert.equal(init.signal, signal);
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      const headers = new Headers(init.headers);
      assert.equal(headers.get(OWNER_KEY_HEADER), 'owner-key');
      assert.equal(headers.get('content-type'), 'application/json');
      assert.equal(headers.get('authorization'), null);
      return Response.json(snapshot);
    },
  });
  assert.deepEqual(Object.keys(client), Object.keys(operations));
  assert.deepEqual(await client.view({}, { signal }), snapshot);
});

test('wait exposes a split opened frame before its single final result', async () => {
  const { promise, resolve } =
    Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const client = createClient({
    origin,
    auth: agent,
    async fetch(url, init) {
      assert.equal(url, `${origin}${RPC_PATH}/wait`);
      assert.equal(init.body, JSON.stringify({ source: opened.source.value }));
      const headers = new Headers(init.headers);
      assert.equal(headers.get('authorization'), 'Bearer control-token');
      assert.equal(headers.get('accept'), WAIT_CONTENT_TYPE);
      return waitResponse(new ReadableStream({ start: resolve }));
    },
  });
  const wait = client
    .wait({ source: opened.source.value })
    [Symbol.asyncIterator]();
  const first = wait.next();
  const stream = await promise;
  const bytes = encodeWaitFrame(early);
  const split = bytes.indexOf(0xf0) + 2;
  assert.ok(split > 1);
  stream.enqueue(bytes.subarray(0, split));
  stream.enqueue(bytes.subarray(split));
  assert.deepEqual(await first, { done: false, value: early });
  stream.enqueue(new Uint8Array([10]));
  stream.enqueue(encodeWaitFrame(final));
  stream.close();
  assert.deepEqual(await wait.next(), { done: false, value: final });
  assert.equal((await wait.next()).done, true);
});

test('RPC failures preserve their codes before and during a wait', async () => {
  const error = {
    error: 'LISTENER_ACTIVE',
    message: 'Another agent is waiting',
  };
  const client = createClient({
    origin,
    auth: agent,
    fetch: async () => Response.json(error, { status: 409 }),
  });
  const input = { source: opened.source.value };
  await assert.rejects(client.wait(input)[Symbol.asyncIterator]().next(), {
    name: 'RpcError',
    code: error.error,
    status: 409,
    message: `${error.error}: ${error.message}`,
  });

  const late = {
    event: 'error',
    error: 'ERROR',
    message: 'Wait failed',
  } as const;
  const stream = createClient({
    origin,
    auth: agent,
    fetch: async () =>
      waitResponse(`${JSON.stringify(early)}\n${JSON.stringify(late)}\n`),
  })
    .wait(input)
    [Symbol.asyncIterator]();
  assert.deepEqual((await stream.next()).value, early);
  await assert.rejects(
    stream.next(),
    (failure: unknown) =>
      failure instanceof RpcError &&
      failure.code === late.error &&
      failure.status === undefined,
  );
});

test('closing a wait iterator cancels the response body', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const client = createClient({
    origin,
    auth: agent,
    fetch: async () =>
      waitResponse(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encodeWaitFrame(early));
          },
          cancel() {
            resolve();
          },
        }),
      ),
  });
  for await (const event of client.wait({ source: opened.source.value })) {
    assert.deepEqual(event, early);
    break;
  }
  await promise;
});

test('wait rejects missing, repeated, incomplete, and malformed final frames', async () => {
  const start = `${JSON.stringify(early)}\n`;
  const end = JSON.stringify(final);
  const malformed = (feedback: unknown[]) =>
    `${start}${JSON.stringify({ ...final, result: { ...final.result, feedback } })}\n`;
  for (const body of [
    start,
    `${start}${start}${end}\n`,
    `${start}${end}\n${end}\n`,
    `${start}${end}`,
    malformed([null]),
    malformed([{ ...final.result.feedback[0], reviews: [null] }]),
  ]) {
    const client = createClient({
      origin,
      auth: agent,
      fetch: async () => waitResponse(body),
    });
    const wait = client
      .wait({ source: opened.source.value })
      [Symbol.asyncIterator]();
    assert.deepEqual((await wait.next()).value, early);
    await assert.rejects(wait.next(), { code: 'INVALID_RESPONSE' });
  }
});

test('wait normalizes invalid UTF-8 and preserves transport failures', async () => {
  const input = { source: opened.source.value };
  for (const bytes of [[0xff], [0xf0, 0x9f]]) {
    const client = createClient({
      origin,
      auth: agent,
      fetch: async () => waitResponse(new Uint8Array(bytes)),
    });
    await assert.rejects(Array.fromAsync(client.wait(input)), {
      name: 'RpcError',
      code: 'INVALID_RESPONSE',
    });
  }

  const fetchError = new TypeError('Fetch failed');
  const abortError = new DOMException('Wait cancelled', 'AbortError');
  const client = createClient({
    origin,
    auth: agent,
    async fetch(_, { signal }) {
      if (!signal) throw fetchError;
      return waitResponse(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encodeWaitFrame(early));
            signal.addEventListener('abort', () =>
              controller.error(signal.reason),
            );
          },
        }),
      );
    },
  });
  await assert.rejects(
    Array.fromAsync(client.wait(input)),
    (error) => error === fetchError,
  );
  const controller = new AbortController();
  const wait = client
    .wait(input, { signal: controller.signal })
    [Symbol.asyncIterator]();
  assert.deepEqual((await wait.next()).value, early);
  controller.abort(abortError);
  await assert.rejects(wait.next(), (error) => error === abortError);
});

test('wait returns the open-only result or the result of completing an ended session', async () => {
  const source = opened.source.value;
  const completed = {
    ...opened,
    id: opened.session,
    title: 'Page',
    createdAt: 1,
    ended: false,
    instruction: '',
    pending: final.result.feedback[0].reviews,
    sent: [
      {
        id: 'f1',
        reviewIds: ['another-review'],
        revision: '1',
        status: 'queued',
      },
    ],
    agent: 'idle',
  } as const;
  const cases = [
    {
      input: { source, openOnly: true },
      frames: [early, { event: 'result', result: opened }],
    },
    {
      input: { source, openOnly: true, done: 'r1' },
      frames: [early, { event: 'result', result: completed }],
    },
    {
      input: { source, done: 'r1' },
      frames: [{ event: 'result', result: { status: 'ended', session: 's1' } }],
    },
    {
      input: { source },
      frames: [{ ...early, ended: true }, final],
    },
    {
      input: { source, openOnly: true, done: 'r1' },
      frames: [{ event: 'result', result: { status: 'ended', session: 's1' } }],
    },
    {
      input: { source },
      frames: [
        early,
        { event: 'result', result: { status: 'interrupted', session: 's1' } },
      ],
    },
  ] as const;
  for (const { input, frames } of cases) {
    const client = createClient({
      origin,
      auth: agent,
      fetch: async () =>
        waitResponse(
          frames.map((frame) => `${JSON.stringify(frame)}\n`).join(''),
        ),
    });
    const events = await Array.fromAsync(client.wait(input));
    assert.deepEqual(events, frames);
    const expected = frames.at(-1);
    if (expected?.event === 'result' && expected.result === completed) {
      const terminal = events.at(-1);
      assert.ok(terminal?.event === 'result' && 'url' in terminal.result);
      assert.equal(terminal.result.agent, 'idle');
      assert.deepEqual(terminal.result.sent, completed.sent);
    }
  }
});

test('wait rejects results for the wrong mode and malformed agent views', async () => {
  const source = opened.source.value;
  const openOnly = { source, openOnly: true };
  const cases = [
    { input: { source }, result: opened },
    { input: { source, openOnly: false }, result: opened },
    { input: openOnly, result: final.result },
    ...[
      { id: 1 },
      { title: null },
      { createdAt: 'yesterday' },
      { ended: 'false' },
      { instruction: 1 },
      { pending: 3 },
      { pending: [{ id: 'draft-1' }] },
      {
        sent: [
          { id: 'f1', reviewIds: ['draft-1'], revision: '1', status: 'done' },
        ],
      },
      { agent: 'bogus' },
      { status: 'unknown' },
    ].map((fields) => ({ input: openOnly, result: { ...opened, ...fields } })),
  ];
  for (const { input, result } of cases) {
    const client = createClient({
      origin,
      auth: agent,
      fetch: async () =>
        waitResponse(
          `${JSON.stringify(early)}\n${JSON.stringify({ event: 'result', result })}\n`,
        ),
    });
    const wait = client.wait(input)[Symbol.asyncIterator]();
    assert.deepEqual((await wait.next()).value, early);
    await assert.rejects(wait.next(), { code: 'INVALID_RESPONSE' });
  }
});
