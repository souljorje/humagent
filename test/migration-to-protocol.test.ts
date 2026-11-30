import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { apply, migrateSession } from '@/session';
import {
  createClient,
  encodeWaitFrame,
  OPEN_PATH,
  RPC_PATH,
  WAIT_CONTENT_TYPE,
  type WaitEvent,
} from '../dist/node/protocol.js';

test('the built wait client receives comments from migrated feedback', async () => {
  const origin = 'http://127.0.0.1:4100';
  const source = { kind: 'file', value: '/site/index.html' } as const;
  const locator = {
    selector: 'h1',
    url: source.value,
    textNode: 2,
    coordinates: { x: 4, y: 8, space: 'document' },
  };
  const point = { x: 0, y: 20, units: 'page' };
  const comment = 'Shorten the headline.';
  const session = migrateSession({
    format: 5,
    session: {
      id: 's1',
      title: 'Page',
      source: { ...source, network: false },
      sessionKey: 'owner-key',
      revision: 'r1',
      createdAt: '2026-11-30T10:00:00.000Z',
      ended: false,
      pending: [],
      instruction: '',
      feedback: [
        {
          id: 'f1',
          revision: 'r1',
          status: 'queued',
          deliveries: 0,
          reviews: [
            {
              id: 'comment-1',
              kind: 'comment',
              comment,
              target: { ...locator, point: { units: 'page' } },
            },
            {
              id: 'comment-2',
              kind: 'comment',
              comment: 'Keep this wording.',
              target: { selector: 'h2', point },
            },
          ],
        },
      ],
      completed: [],
    },
  });
  const taken = apply(session, {
    type: 'take',
    role: 'agent',
    at: session.lastWriteAt + 1,
    receipt: 'receipt-1',
  });
  assert.ok(taken.ok && taken.delivery);
  const opened: WaitEvent = {
    event: 'opened',
    session: session.id,
    source,
    url: `${origin}${OPEN_PATH}#owner-key`,
    viewing: false,
    note: 'Page ready',
  };
  const result: WaitEvent = {
    event: 'result',
    result: { ...taken.delivery, session: session.id },
  };
  const app = new Hono().post(`${RPC_PATH}/wait`, (c) =>
    c.body(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encodeWaitFrame(opened));
          controller.enqueue(encodeWaitFrame(result));
          controller.close();
        },
      }),
      200,
      { 'content-type': WAIT_CONTENT_TYPE },
    ),
  );
  const client = createClient({
    origin,
    auth: { role: 'agent', token: 'control-token' },
    fetch: async (url, init) => app.request(url, init),
  });
  const events = await Array.fromAsync(client.wait({ source: source.value }));
  assert.deepEqual(events, [opened, result]);
  const final = events[1];
  assert.ok(
    final?.event === 'result' &&
      'status' in final.result &&
      final.result.status === 'feedback',
  );
  const [first, second] = final.result.feedback[0].reviews;
  assert.equal(first.summary.comment, comment);
  assert.deepEqual(first.targets, [locator]);
  assert.deepEqual(second.targets, [{ selector: 'h2', point }]);
});
