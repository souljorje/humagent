import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http, { type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import type {
  OpenedArtifact,
  OpenOnlyResult,
  WaitEvent,
} from '@humagent/contracts/wire';
import { createAgentClient } from '@humagent/rpc-client/agent';
import { createOwnerClient } from '@humagent/rpc-client/owner';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
export const cli = fileURLToPath(
  new URL('../dist/node/cli.js', import.meta.url),
);
const execute = promisify(execFile);

export function fixture(name: string) {
  fs.mkdirSync(local, { recursive: true });
  return fs.mkdtempSync(path.join(local, `test-${name}-`));
}

export async function until(condition: () => unknown, message: string) {
  for (let i = 0; i < 250; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

/** Run the built CLI on one data directory with `node` or `bun`. */
export function cliRunner(home: string, runtime = 'node') {
  const env = { ...process.env, HUMAGENT_PORT: '0' };
  const launch = (args: string[], timeout?: number) =>
    execute(runtime, [cli, ...args, '--home', home], { env, timeout });
  const run = async (...args: string[]) => {
    const result = await launch(args, 15000);
    return { ...result, value: JSON.parse(result.stdout) };
  };
  const recordPath = path.join(home, 'server.json');
  const record = () => JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  async function stop() {
    const result = (await run('stop')).value;
    await until(() => !fs.existsSync(recordPath), 'The server must stop');
    return result;
  }
  return { launch, run, record, stop };
}

export function sourceFixture(root: string, name = 'index.html') {
  const source = path.join(root, 'artifacts', name);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, '<!doctype html><h1 id="title">CLI test</h1>');
  return source;
}

export async function loopback(handler: RequestListener) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    server,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export const agentClient = ({ origin, token }: Record<string, string>) =>
  createAgentClient(origin, token);

export function ownerClient(opened: OpenedArtifact) {
  const { origin, hash } = new URL(opened.url);
  const key = hash.slice(1);
  return {
    origin,
    key,
    client: createOwnerClient(origin, key),
  };
}

export async function opened(
  events: Promise<AsyncIterable<WaitEvent>>,
): Promise<OpenOnlyResult> {
  const [first, final, ...rest] = await Array.fromAsync(await events);
  assert.equal(first?.event, 'opened');
  assert.ok(final?.event === 'result' && final.result.status === 'opened');
  assert.equal(rest.length, 0);
  return final.result;
}

export const sampleReview = (source: string, comment = 'Revise it.') => ({
  tool: 'comment',
  context: { page: source, revision: 'revision' },
  targets: [{ id: 'title', selector: '#title', text: 'CLI test' }],
  summary: { title: 'Comment', items: [], comment },
  changes: [],
});
