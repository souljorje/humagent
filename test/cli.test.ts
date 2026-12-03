import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  cli,
  cliRunner,
  fixture,
  ownerClient,
  sampleReview,
  sourceFixture,
} from './fixtures';

const { version } = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

for (const runtime of ['node', 'bun'])
  test(`on ${runtime}, the agent processes saved feedback and transfers ownership`, async () => {
    const root = fixture('cli-' + runtime);
    const source = sourceFixture(root);
    const { run, stop } = cliRunner(path.join(root, 'home'), runtime);
    try {
      const { value: opened } = await run(source, '--no-wait', '--no-open');
      const log = path.join(root, 'home', 'server.log');
      assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).runtime, runtime);
      const owner = ownerClient(opened).client;
      const draft = await owner.saveDraft({ review: sampleReview(source) });
      const instruction = await owner.setInstruction({
        instruction: 'Check this.',
      });
      await owner.send({
        operation: 'send-1',
        revision: 'revision',
        checked: [{ id: draft.reviewId, version: 1 }],
        instructionVersion: instruction.session.instructionVersion,
      });

      await stop();
      const artifact = opened.session;
      const first = (
        await run('wait', artifact, '--attempt', 'first', '--no-open')
      ).value;
      assert.equal(first.session, artifact);
      assert.equal(first.feedback[0].instruction, 'Check this.');
      assert.equal(first.feedback[0].reviews[0].id, draft.reviewId);

      const home = fs.realpathSync(path.join(root, 'home'));
      await assert.rejects(
        run('wait', artifact, '--attempt', 'second', '--no-open'),
        (error: { stdout: string }) =>
          JSON.parse(error.stdout).error ===
          `ATTEMPT_CONFLICT: Processing attempt first owns artifact ${artifact}. To transfer ownership, run:\nhumagent transfer ${artifact} --from first --to second --home '${home}'`,
      );
      await run('transfer', artifact, '--from', 'first', '--to', 'second');
      const current = (await run(artifact, '--attempt', 'second', '--no-open'))
        .value;
      assert.equal(current.feedback[0].id, first.feedback[0].id);
      assert.notEqual(current.receipt, first.receipt);

      await run(
        'report',
        artifact,
        '--attempt',
        'second',
        '--receipt',
        current.receipt,
        '--review',
        draft.reviewId,
        '--state',
        'failed',
        '--note',
        'Source edit failed.',
      );
      await run(artifact, '--no-wait', '--done', current.receipt);
      const queried = (
        await run('query', artifact, '--tool', 'comment', '--limit', '1')
      ).value;
      assert.equal(queried.items[0].outcome.state, 'failed');
      assert.equal(queried.items[0].instructionOutcome.state, 'completed');
      assert.equal(queried.items[0].review.context.revision, 'revision');

      const moved = sourceFixture(root, 'renamed.html');
      await run('rebind', artifact, '--source', moved);
      const reopened = (await run(moved, '--no-wait', '--no-open')).value;
      assert.equal(reopened.session, artifact);
      assert.equal(
        (await ownerClient(reopened).client.view({})).session.sent[0]?.context
          .source?.value,
        source,
      );
      await run('end', artifact);
      assert.equal((await run('clean', artifact)).value.removed, 0);
      await run('release', artifact, '--attempt', 'second');
      assert.equal((await run('clean', artifact)).value.removed, 1);
    } finally {
      await stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

test('demo opens an editable copy, and help, version, tools, bad input, and old Node start no server', async () => {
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
    const tools: { id: string; guidance: string }[] = JSON.parse(
      sync('tools', '--json'),
    );
    assert.deepEqual(tools.map(({ id }) => id).sort(), [
      'comment',
      'form',
      'text-edit',
    ]);
    assert.ok(tools.every(({ guidance }) => guidance.trim()));
    for (const args of [['unknown'], ['wait', '--bad'], ['end']])
      assert.throws(() => sync(...args));
    const old = spawnSync(
      'node',
      [
        '--input-type=module',
        '--eval',
        `Object.defineProperty(process.versions, 'node', { value: '25.0.0' });
         process.argv = [process.execPath, ${JSON.stringify(cli)}, 'status', '--home', ${JSON.stringify(home)}, '--json'];
         await import(${JSON.stringify(pathToFileURL(cli).href)});`,
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(old.status, 1);
    assert.match(JSON.parse(old.stdout).error, /Use Node\.js 26 or later/);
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
