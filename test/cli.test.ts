import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { createOperationId } from '@humagent/shared/operation-id';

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
  test(`on ${runtime}, the agent processes saved feedback and gets recovery commands`, async () => {
    const root = fixture('cli-' + runtime);
    const source = sourceFixture(root);
    const home = path.join(root, 'home');
    const { run, stop } = cliRunner(home, runtime);
    try {
      const { value: opened } = await run(source, '--no-wait', '--no-open');
      const log = path.join(root, 'home', 'server.log');
      assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).runtime, runtime);
      const owner = ownerClient(opened).client;
      const draft = await owner.saveDraft({ review: sampleReview(source) });
      const instruction = await owner.setInstruction({
        instruction: 'Check this.',
        instructionVersion: draft.artifact.instructionVersion,
      });
      await owner.send({
        operation: createOperationId(),
        revision: 'revision',
        page: '/',
        checked: [{ id: draft.reviewId, version: 1 }],
        instructionVersion: instruction.artifact.instructionVersion,
      });

      await stop();
      const artifact = opened.artifact;
      const { value: first } = await run('wait', artifact, '--no-open');
      assert.equal(first.artifact, artifact);
      assert.equal(first.feedback[0].instruction, 'Check this.');
      assert.equal(first.feedback[0].reviews[0].id, draft.reviewId);

      const conflict = await run('wait', artifact, '--no-open').then(
        () => assert.fail('Expected an attempt conflict'),
        ({ stdout }) => JSON.parse(stdout).error,
      );
      const { attempt, transferCommand, waitCommand } = conflict;
      assert.equal(conflict.code, 'ATTEMPT_CONFLICT');
      assert.equal(attempt, first.attempt);
      const replacement = transferCommand.match(/ --to ([\w-]+) /)?.[1];
      assert.ok(replacement);
      assert.equal(
        transferCommand,
        `humagent transfer ${artifact} --from ${attempt} --to ${replacement} --home '${home}'`,
      );
      assert.equal(
        waitCommand,
        `humagent wait ${artifact} --attempt ${replacement} --home '${home}'`,
      );
      const select = ['--attempt', attempt, '--review', draft.reviewId];
      await run(
        'report',
        artifact,
        ...select,
        '--receipt',
        first.receipt,
        '--state',
        'blocked',
        '--action',
        'human',
        '--response-text',
        'Which edit?',
      );
      const blocked = (await owner.view({})).artifact.sent[0]!;
      assert.equal(blocked.state, 'blocked');
      await owner.reply({
        operation: createOperationId(),
        item: { kind: 'review', id: draft.reviewId },
        block: blocked.requestedAction!.block,
        text: 'Use the title.',
      });
      const resumed = (
        await run('wait', artifact, '--attempt', attempt, '--no-open')
      ).value;
      assert.equal(resumed.feedback[0].reviews[0].id, draft.reviewId);
      assert.deepEqual(
        resumed.feedback[0].reviews[0].conversation.map(
          ({ text }: { text: string }) => text,
        ),
        ['Which edit?', 'Use the title.'],
      );
      await run(
        'report',
        artifact,
        ...select,
        '--receipt',
        resumed.receipt,
        '--state',
        'failed',
        '--response-text',
        'Source edit failed.',
      );
      await run(artifact, '--no-wait', '--done', first.receipt);
      const queried = (
        await run('query', artifact, '--tool', 'comment', '--limit', '1')
      ).value;
      assert.equal(queried.items[0].state, 'failed');
      assert.equal(queried.items[0].instruction, 'Check this.');
      assert.equal(queried.items[0].review.context.revision, 'revision');

      const moved = sourceFixture(root, 'renamed.html');
      await run('rebind', artifact, '--source', moved);
      const reopened = (await run(moved, '--no-wait', '--no-open')).value;
      assert.equal(reopened.artifact, artifact);
      assert.equal(
        (await ownerClient(reopened).client.view({})).artifact.sent[0]?.context
          .source?.value,
        source,
      );
      assert.equal((await run('clean', artifact)).value.removed, 2);
      await run('release', artifact, '--attempt', first.attempt);
    } finally {
      await stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

test('demo opens an editable copy, and help, version, tools, and old Node start no server', async () => {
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
    assert.equal(JSON.parse(old.stdout).error.code, 'UNSUPPORTED_RUNTIME');
    assert.equal(fs.existsSync(path.join(home, 'server.json')), false);

    const opened = (await run('demo', '--no-open')).value;
    assert.ok(opened.source.value.startsWith(fs.realpathSync(home)));
    assert.equal((await fetch(opened.url)).status, 200);
  } finally {
    await stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
