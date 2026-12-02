import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  agentClient,
  cli,
  cliRunner,
  fixture,
  ownerClient,
  sampleReview,
  sourceFixture,
  until,
} from './fixtures';

const { version } = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

for (const runtime of ['node', 'bun'])
  test(`on ${runtime}, the agent receives feedback, gets it again after a restart, and completes it`, async () => {
    const root = fixture('cli-' + runtime);
    const source = sourceFixture(root);
    const { run, record, stop } = cliRunner(path.join(root, 'home'), runtime);
    try {
      const { value: opened } = await run(source, '--no-wait', '--no-open');
      const log = path.join(root, 'home', 'server.log');
      assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).runtime, runtime);
      const owner = ownerClient(opened).client;
      const agent = agentClient(record());
      const change = {
        id: 'text',
        type: 'text',
        target: 0,
        value: 'New title',
      };
      const draft = await owner.saveDraft({
        review: { ...sampleReview(source), changes: [change] },
      });

      const waiting = run('wait', source, '--no-open');
      await until(async () => {
        const status = await agent.status({ session: opened.session });
        return 'agent' in status && status.agent === 'connected';
      }, 'The agent must wait');
      await owner.setInstruction({ instruction: 'Check this.' });
      await owner.send({ revision: 'revision', checked: [draft.reviewId] });
      const delivery = (await waiting).value;
      assert.equal(delivery.status, 'feedback');
      assert.equal(delivery.session, opened.session);
      assert.equal(delivery.feedback[0].instruction, 'Check this.');
      assert.equal(delivery.feedback[0].reviews[0].id, draft.reviewId);
      assert.equal(delivery.feedback[0].deliveries, 1);

      // Unfinished feedback survives a restart and comes again.
      await stop();
      const directory = path.join(root, 'home', 'sessions');
      const file = fs.readFileSync(
        path.join(directory, opened.session + '.json'),
        'utf8',
      );
      const invalidTargets = {
        'fractional-target': 0.5,
        'past-last-target': 1,
      };
      for (const [id, target] of Object.entries(invalidTargets)) {
        const copy = JSON.parse(file);
        copy.session.id = id;
        copy.session.reviews[0].changes[0].target = target;
        fs.writeFileSync(
          path.join(directory, id + '.json'),
          JSON.stringify(copy),
        );
      }
      const again = (await run(source, '--no-open')).value;
      assert.equal(again.session, opened.session);
      assert.equal(again.feedback[0].id, delivery.feedback[0].id);
      assert.equal(again.feedback[0].deliveries, 2);
      assert.deepEqual(again.feedback[0].reviews[0].changes, [
        { ...change, order: 1 },
      ]);
      const status = await agentClient(record()).status({});
      assert.ok('errors' in status);
      assert.deepEqual(
        status.errors.map(({ id }) => id).sort(),
        Object.keys(invalidTargets),
      );
      const args = ['--no-open', '--no-wait', '--done', again.receipt];
      const done = (await run(source, ...args)).value;
      assert.equal(done.session, opened.session);
      assert.deepEqual(done.sent, []);
    } finally {
      await stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

test('demo opens an editable copy, and help, version, bad input, and old Node start no server', async () => {
  const home = fixture('demo');
  const sync = (...args: string[]) =>
    execFileSync('node', [cli, ...args, '--home', home], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const { run, stop } = cliRunner(home);
  try {
    assert.match(sync('--help'), /humagent wait <source>/);
    assert.equal(sync('--version').trim(), version);
    for (const args of [['unknown'], ['wait', '--bad'], ['end']])
      assert.throws(() => sync(...args));
    for (const [args, json] of [
      [['status', '--', '--json', 'extra'], false],
      [['--bad', '--', '--json'], false],
      [['--bad', '--json'], true],
      [['--json', '--json'], true],
    ] as const) {
      const result = spawnSync(
        'node',
        [
          '--input-type=module',
          '--eval',
          "Object.defineProperty(process.stdout, 'isTTY', { value: true }); await import(process.argv[1]);",
          '--',
          pathToFileURL(cli).href,
          ...args,
        ],
        { encoding: 'utf8' },
      );
      assert.equal(result.status, 1);
      if (json) assert.equal(typeof JSON.parse(result.stdout).error, 'string');
      else {
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /^Humagent: /);
      }
    }
    const old = spawnSync(
      'node',
      [
        '--input-type=module',
        '--eval',
        `Object.defineProperty(process.versions, 'node', { value: '23.0.0' });
         process.argv = [process.execPath, ${JSON.stringify(cli)}, 'status', '--home', ${JSON.stringify(home)}, '--json'];
         await import(${JSON.stringify(pathToFileURL(cli).href)});`,
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(old.status, 1);
    assert.match(JSON.parse(old.stdout).error, /Use Node\.js 24 or later/);
    assert.equal(fs.existsSync(path.join(home, 'server.json')), false);

    const opened = (await run('demo', '--no-open')).value;
    assert.ok(opened.source.value.startsWith(fs.realpathSync(home)));
    const { origin } = ownerClient(opened);
    assert.equal((await fetch(opened.url)).status, 200);
    assert.equal((await fetch(new URL('index.css', origin))).status, 200);
  } finally {
    await stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
