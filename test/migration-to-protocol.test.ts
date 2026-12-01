import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  agentClient,
  cliRunner,
  fixture,
  legacyFile,
  loopback,
  opened,
  ownerClient,
  sourceFixture,
} from './fixtures.ts';

const locator = {
  id: 'title',
  text: 'Original',
  textNode: 2,
  anchor: { start: 0, quote: 'Original', offset: 1 },
};

const malformedTarget = {
  ...locator,
  selector: 42,
  url: false,
  found: true,
  coordinates: { x: 4, y: '8', space: 'element' },
  point: { units: 'page' },
  anchor: { ...locator.anchor, start: -1, end: 1.5, prefix: 5, suffix: {} },
};

test('the built CLI delivers and completes a migrated localhost app receipt', async () => {
  const home = fixture('migration-app');
  const app = await loopback((_, response) =>
    response.setHeader('content-type', 'text/html').end('<h1>Original</h1>'),
  );
  const server = cliRunner(home);
  const id = 'old-app-session';
  const route = '/editor?preview=1';
  const url = app.origin + route;
  const legacyUrl = url.replace('127.0.0.1', 'localhost');
  const fragment = '#/draft?tab=live';
  const { file } = legacyFile(
    5,
    { kind: 'url', value: legacyUrl + fragment, network: true },
    id,
  );
  const directory = path.join(home, 'sessions');
  const stored = path.join(directory, id + '.json');
  fs.mkdirSync(directory);
  fs.writeFileSync(stored, JSON.stringify(file));
  try {
    const delivery = (await server.run('wait', url, '--no-open')).value;
    assert.equal(delivery.status, 'feedback');
    assert.equal(delivery.session, id);
    assert.equal(delivery.feedback[0].id, 'sent-feedback');
    assert.equal(delivery.feedback[0].deliveries, 2);
    assert.equal(delivery.feedback[0].reviews[0].context.page, url + fragment);
    assert.equal(
      delivery.feedback[0].reviews[0].changes[0].value,
      'Replacement',
    );

    const completed = (
      await server.run(
        'wait',
        legacyUrl,
        '--done',
        delivery.receipt,
        '--no-wait',
        '--no-open',
      )
    ).value;
    assert.equal(completed.session, id);
    assert.deepEqual(completed.sent, []);
    assert.equal(ownerClient(completed).key, 'legacy-secret');
    const saved = JSON.parse(fs.readFileSync(stored, 'utf8'));
    assert.equal(saved.session.source.value, app.origin + '/');
    assert.ok(saved.session.completedReceipts.includes(delivery.receipt));
    assert.deepEqual(fs.readdirSync(directory), [id + '.json']);

    await server.stop();
    const reopened = (await server.run('wait', url, '--no-wait', '--no-open'))
      .value;
    assert.equal(reopened.session, id);
    const { session } = await ownerClient(reopened).client.view({});
    assert.equal(session.pending[0].context.page, url + fragment);
  } finally {
    await server.stop();
    await app.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the built typed client decodes legacy deliveries from the production wait route', async () => {
  const root = fixture('migration');
  const home = path.join(root, 'state');
  const sessions = path.join(home, 'sessions');
  const server = cliRunner(home);
  fs.mkdirSync(sessions, { recursive: true });
  const fixtures = [4, 5, 4, 5].map((value, index) => {
    const format = value as 4 | 5;
    const id = `old-${format}-${index}`;
    const source = sourceFixture(root, `${id}.html`);
    const { file, legacyTarget } = legacyFile(
      format,
      {
        kind: 'file',
        value: source,
        root: path.dirname(source),
        network: false,
      },
      id,
    );
    const malformed = index >= 2;
    const ended = index % 2 === 1 && malformed;
    const altered = {
      ...file,
      session: {
        ...file.session,
        ended,
        feedback: file.session.feedback.map((batch) =>
          batch.status === 'completed'
            ? batch
            : {
                ...batch,
                reviews: [
                  ...batch.reviews,
                  {
                    id: 'legacy-comment-1',
                    kind: 'comment',
                    comment: 'Shorten the headline.',
                    target: malformed
                      ? {
                          ...malformedTarget,
                          anchor:
                            index === 2
                              ? malformedTarget.anchor
                              : {
                                  ...malformedTarget.anchor,
                                  start: 2 ** 53,
                                  end: '8',
                                },
                        }
                      : { ...legacyTarget, point: { units: 'page' } },
                  },
                  {
                    id: 'legacy-comment-2',
                    kind: 'comment',
                    comment: 'Keep this wording.',
                    target: {
                      id: null,
                      text: [],
                      selector: 'h2',
                      point: { x: 0, y: 20, units: 'page' },
                      anchor: [],
                    },
                  },
                ],
              },
        ),
      },
    };
    if (ended) altered.session.pending = [];
    fs.writeFileSync(
      path.join(sessions, `${id}.json`),
      JSON.stringify(altered),
    );
    return { id, source, legacyTarget, malformed, ended };
  });
  try {
    // Start the real built service on a separate source.
    await server.run(
      sourceFixture(root, 'starter.html'),
      '--no-open',
      '--no-wait',
    );
    const agent = agentClient(server.record());
    for (const { id, source, legacyTarget, malformed, ended } of fixtures) {
      const initial = await agent.status({ session: id });
      assert.ok('agent' in initial);
      assert.equal(initial.agent, 'sent');
      if (!ended) {
        const open = await opened(agent.wait({ source, openOnly: true }));
        assert.equal(open.session, id);
        assert.equal(ownerClient(open).key, 'legacy-secret');
        const restored = await ownerClient(open).client.view({});
        assert.equal(restored.session.instruction, 'Saved instruction');
        assert.equal(restored.session.pending[0].marker?.y, 13);
      }
      const [opening, final] = await Array.fromAsync(agent.wait({ source }));
      assert.ok(opening?.event === 'opened' && opening.session === id);
      assert.ok(
        final?.event === 'result' &&
          'status' in final.result &&
          final.result.status === 'feedback',
      );
      const [batch] = final.result.feedback;
      assert.equal(batch.deliveries, 2);
      assert.equal(batch.instruction, 'Outstanding instruction');
      assert.deepEqual(batch.reviews[1].targets, []);
      assert.equal(batch.reviews[1].summary.comment, 'Comment on details');
      assert.deepEqual(batch.reviews[0].summary, {
        title: 'Text edit',
        comment: 'Change wording',
        items: [{ label: 'Text', value: 'Replacement', oldValue: 'Original' }],
      });
      const [first, second] = batch.reviews.slice(-2);
      assert.deepEqual(first.summary, {
        title: 'Comment',
        items: [],
        comment: 'Shorten the headline.',
      });
      assert.deepEqual(first.targets, [
        malformed
          ? { ...locator, anchor: { quote: 'Original', offset: 1 } }
          : legacyTarget,
      ]);
      assert.deepEqual(second.targets, [
        { selector: 'h2', point: { x: 0, y: 20, units: 'page' } },
      ]);
      const completed = await Array.fromAsync(
        agent.wait({ source, done: final.result.receipt, openOnly: true }),
      );
      if (ended)
        assert.deepEqual(completed, [
          { event: 'result', result: { status: 'ended', session: id } },
        ]);
      else
        assert.ok(
          completed[1]?.event === 'result' &&
            'sent' in completed[1].result &&
            !completed[1].result.sent?.length,
        );
    }
  } finally {
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
