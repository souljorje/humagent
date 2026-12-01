import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  agentClient,
  cliRunner,
  fixture,
  loopback,
  ownerClient,
  sampleReview,
  sourceFixture,
  until,
} from './fixtures.ts';

const cli = fileURLToPath(new URL('../dist/node/cli.js', import.meta.url));
const pkg = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

test('one session serves each localhost app origin and opens each entry page', async () => {
  const home = fixture('app-cli');
  const server = cliRunner(home);
  const app = await loopback((request, response) =>
    response
      .setHeader('content-type', 'text/html')
      .end('<p>' + request.url + '</p>'),
  );
  const route = '/pages/start%20here?view=full&part=two';
  const sourcePath = async (url: string) =>
    /"sourcePath":("[^"]*")/.exec(await (await fetch(url)).text())?.[1];
  try {
    const root = (
      await server.run(
        'wait',
        app.origin.replace('127.0.0.1', 'localhost') + '/',
        '--no-wait',
        '--no-open',
      )
    ).value;
    const short = (
      await server.run(
        app.origin.replace('127.0.0.1', 'localhost') + route + '#ignored',
        '--no-wait',
        '--no-open',
      )
    ).value;
    const long = (
      await server.run('wait', app.origin + route, '--no-wait', '--no-open')
    ).value;
    assert.deepEqual(long, short);
    assert.equal(short.session, root.session);
    for (const opened of [root, short])
      assert.deepEqual(opened.source, { kind: 'url', value: app.origin + '/' });
    const { origin } = new URL(short.url);
    assert.equal(new URL(root.url).origin, origin);
    assert.notEqual(origin, app.origin);
    assert.notEqual(origin, server.record().origin);
    assert.equal(await sourcePath(root.url), JSON.stringify('/'));
    assert.equal(await sourcePath(short.url), JSON.stringify(route));
    assert.ok(
      (await (await fetch(origin + route)).text()).endsWith(
        '<p>' + route + '</p>',
      ),
    );
  } finally {
    await server.stop();
    await app.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the built CLI keeps feedback, drafts, and receipts through restart', async () => {
  const root = fixture('cli');
  const home = path.join(root, 'state');
  const source = sourceFixture(root);
  const { run, record, stop } = cliRunner(home);
  try {
    const localStatus = (await run('status')).value;
    assert.equal(localStatus.serverRunning, false);
    assert.deepEqual(await stop(), { stopped: true, alreadyStopped: true });
    const { value: opened, stderr: opening } = await run(
      source,
      '--no-wait',
      '--no-open',
    );
    assert.ok(opening.includes(opened.url));
    const started = JSON.parse(
      fs.readFileSync(path.join(home, 'server.log'), 'utf8').trim(),
    );
    assert.equal(started.runtime, 'node');
    const agent = agentClient(record());
    const owner = ownerClient(opened).client;
    const first = await owner.saveDraft({ review: sampleReview(source) });

    const pending = run('wait', source, '--no-open');
    void pending.catch(() => {});
    await until(async () => {
      const status = await agent.status({ session: opened.session });
      return 'agent' in status && status.agent === 'connected';
    }, 'Agent must start waiting');
    await owner.setInstruction({ instruction: 'Check this interface.' });
    await owner.send({ revision: 'revision', checked: [first.reviewId] });
    const { value: batch, stderr } = await pending;
    assert.match(stderr, /Waiting until the user/);
    assert.equal(batch.status, 'feedback');
    assert.equal(batch.feedback[0].reviews[0].id, first.reviewId);
    assert.equal(batch.feedback[0].instruction, 'Check this interface.');
    assert.equal(batch.session, opened.session);
    assert.equal((await run('status', opened.session)).value.agent, 'working');

    const second = await owner.saveDraft({ review: sampleReview(source) });
    await owner.setInstruction({ instruction: 'Saved across restart.' });
    assert.deepEqual(await stop(), { stopped: true });

    const pid = Number(
      execFileSync('node', ['-p', 'process.pid'], { encoding: 'utf8' }),
    );
    const recordPath = path.join(home, 'server.json');
    const abandoned = ['.recovery', '.recovery.1'];
    for (const suffix of ['', ...abandoned])
      fs.writeFileSync(recordPath + suffix, JSON.stringify({ pid }));

    const resumed = (await run('wait', source, '--no-wait', '--no-open')).value;
    for (const suffix of abandoned)
      assert.equal(fs.existsSync(recordPath + suffix), false);
    assert.equal(resumed.session, opened.session);
    // The session reuses its port, so an open tab keeps its owner key.
    assert.equal(new URL(resumed.url).origin, new URL(opened.url).origin);
    const status = (await run('status', opened.session)).value;
    assert.equal(status.agent, 'sent');
    assert.equal(status.pending[0].id, second.reviewId);
    assert.equal(status.instruction, 'Saved across restart.');
    await assert.rejects(
      () => run('end', opened.session),
      (error: unknown) =>
        typeof (error as { stdout?: string }).stdout === 'string' &&
        /DISCARD_REQUIRED/.test((error as { stdout: string }).stdout),
    );
    const redelivered = (await run(source, '--no-open')).value;
    assert.equal(redelivered.feedback[0].id, batch.feedback[0].id);
    assert.equal(redelivered.feedback[0].deliveries, 2);
    await assert.rejects(() =>
      run(source, '--no-wait', '--no-open', '--done', batch.receipt),
    );
    // The owner ends the session. Its unfinished feedback stays for the agent.
    const ended = await owner.endSession({ discard: true });
    assert.equal(ended.session.ended, true);
    assert.equal(ended.session.pending.length, 0);
    assert.equal(ended.session.sent.length, 1);
    const refuseBrowser = `
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      childProcess.spawn = () => { throw new Error('Unexpected browser launch'); };
      syncBuiltinESMExports();
    `;
    const recovered = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--import',
          `data:text/javascript,${encodeURIComponent(refuseBrowser)}`,
          cli,
          source,
          '--home',
          home,
        ],
        { encoding: 'utf8', timeout: 12000 },
      ),
    );
    assert.equal(recovered.feedback[0].id, batch.feedback[0].id);
    assert.equal(recovered.feedback[0].deliveries, 3);
    fs.unlinkSync(source);
    const completed = await run(
      source,
      '--no-open',
      '--done',
      recovered.receipt,
    );
    assert.equal(completed.stderr, '');
    assert.deepEqual(completed.value, {
      status: 'ended',
      session: opened.session,
    });
    assert.deepEqual((await run('clean')).value, { removed: 0 });
    assert.deepEqual((await run('status')).value.sessions, []);
  } finally {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function checkLegacyStop(legacyVersion: string) {
  const home = fixture('legacy-stop');
  const { run, record } = cliRunner(home);
  const file = path.join(home, 'server.json');
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { createServer } from 'node:http';
    import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
    const [file, legacyVersion] = process.argv.slice(1);
    const server = createServer((req, res) => {
      if (req.url !== '/health') {
        res.writeHead(404).end();
        return;
      }
      const record = JSON.parse(readFileSync(file, 'utf8'));
      if (record.token === 'replace-record')
        writeFileSync(file, JSON.stringify({ ...record, token: 'replaced' }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          app: 'humagent',
          pid: record.token === 'wrong-pid' ? 0 : process.pid,
          version: record.token === 'wrong-version' ? '9.9.9' : legacyVersion,
        }),
      );
    });
    process.on('SIGTERM', () => setTimeout(() => {
      unlinkSync(file);
      server.close(() => process.exit(0));
    }, 250));
    server.listen(0, '127.0.0.1', () => {
      writeFileSync(file, JSON.stringify({
        pid: process.pid, origin: 'http://127.0.0.1:' + server.address().port,
        token: 'wrong-pid', version: legacyVersion,
      }));
      process.send('listening');
    });
  `,
      file,
      legacyVersion,
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  const exit = once(child, 'exit');
  try {
    await once(child, 'message', { signal: AbortSignal.timeout(5000) });
    assert.deepEqual((await run('stop')).value, {
      stopped: true,
      alreadyStopped: true,
    });
    fs.writeFileSync(
      file,
      JSON.stringify({ ...record(), token: 'wrong-version' }),
    );
    assert.deepEqual((await run('stop')).value, {
      stopped: true,
      alreadyStopped: true,
    });
    assert.equal(child.exitCode, null);
    fs.writeFileSync(
      file,
      JSON.stringify({ ...record(), token: 'replace-record' }),
    );
    await assert.rejects(
      () => run('stop'),
      (error: unknown) => {
        assert.match(
          (error as { stdout: string }).stdout,
          /server record changed/,
        );
        return true;
      },
    );
    assert.equal(record().token, 'replaced');
    assert.deepEqual((await run('stop')).value, { stopped: true });
    assert.equal(child.exitCode, 0);
    assert.equal(fs.existsSync(file), false);
  } finally {
    child.kill('SIGKILL');
    await exit;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('stop verifies and waits for a legacy server with a different version', () =>
  checkLegacyStop('0.0.0'));

test('stop verifies and waits for a legacy server with the same version', () =>
  checkLegacyStop(pkg.version));

test('the demo uses its editable files and waits can be interrupted by stop', async () => {
  const home = fixture('demo');
  const { run, record, stop } = cliRunner(home);
  try {
    const opened = (await run('demo', '--no-open')).value;
    const { origin, client } = ownerClient(opened);
    assert.equal((await fetch(new URL('index.css', origin))).status, 200);
    assert.equal((await fetch(new URL('index.js', origin))).status, 200);
    fs.appendFileSync(opened.source.value, '\n<!-- Local demo edit -->');
    const first = await client.saveDraft({
      review: sampleReview(opened.source.value),
    });
    const pending = run('wait', opened.source.value, '--no-open');
    void pending.catch(() => {});
    const agent = agentClient(record());
    await until(async () => {
      const status = await agent.status({ session: opened.session });
      return 'agent' in status && status.agent === 'connected';
    }, 'Agent must start waiting');
    await stop();
    assert.deepEqual((await pending).value, {
      status: 'interrupted',
      session: opened.session,
    });
    const restarted = (await run('demo', '--no-open')).value;
    assert.equal(restarted.session, opened.session);
    assert.match(
      fs.readFileSync(opened.source.value, 'utf8'),
      /Local demo edit/,
    );
    const owner = ownerClient(restarted).client;
    const saved = await owner.view({});
    assert.equal(saved.session.pending[0].id, first.reviewId);

    // The owner ends the session. Drafts need the discard confirmation.
    const waiting = run('wait', opened.source.value, '--no-open');
    void waiting.catch(() => {});
    const restartedAgent = agentClient(record());
    await until(async () => {
      const status = await restartedAgent.status({ session: opened.session });
      return 'agent' in status && status.agent === 'connected';
    }, 'Agent must wait again');
    await assert.rejects(
      () => owner.endSession({}),
      (error: unknown) =>
        error instanceof Error && /DISCARD_REQUIRED/.test(error.message),
    );
    const ended = await owner.endSession({ discard: true });
    assert.equal(ended.session.ended, true);
    assert.deepEqual((await waiting).value, {
      status: 'ended',
      session: opened.session,
    });
  } finally {
    await stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('generated help, version, invalid commands, and old Node do not start a server', () => {
  const home = fixture('help');
  const run = (args: string[]) =>
    execFileSync('node', [cli, ...args, '--home', home], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  try {
    const help = run(['--help']);
    for (const pattern of [
      /humagent wait <source>/,
      /--done <receipt>  Complete this receipt before waiting\./,
      /--network  Allow external resources in trusted HTML\./,
      /humagent status \[session\]/,
      /humagent end <session>/,
      /--discard/,
      /humagent clean/,
      /humagent demo/,
    ])
      assert.match(help, pattern);
    assert.equal(run(['--version']).trim(), pkg.version);
    for (const args of [
      ['unknown'],
      ['__proto__'],
      ['wait', '--bad'],
      ['end'],
      ['wait', '--discard'],
    ])
      assert.throws(() => run(args));
    const old = spawnSync(
      'node',
      [
        '--input-type=module',
        '--eval',
        `Object.defineProperty(process.versions, 'node', { value: '23.0.0' });
       process.argv = [process.execPath, ${JSON.stringify(cli)}, 'status', '--home', ${JSON.stringify(home)}, '--json'];
       await import(${JSON.stringify(new URL('../dist/node/cli.js', import.meta.url).href)});`,
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(old.status, 1);
    assert.match(JSON.parse(old.stdout).error, /Use Node\.js 24 or later/);
    assert.equal(fs.existsSync(path.join(home, 'server.json')), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
