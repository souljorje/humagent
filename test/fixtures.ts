import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http, { type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  createClient,
  type OpenedSession,
  type OpenOnlyResult,
  type WaitEvent,
} from '../dist/node/protocol.js';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const cli = fileURLToPath(new URL('../dist/node/cli.js', import.meta.url));
const execute = promisify(execFile);

export function fixture(name: string) {
  fs.mkdirSync(local, { recursive: true });
  return fs.mkdtempSync(path.join(local, `test-${name}-`));
}

export async function until(
  condition: () => unknown | Promise<unknown>,
  message: string,
) {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

export function cliRunner(home: string, executable = 'node', entry = cli) {
  const env = { ...process.env, HUMAGENT_PORT: '0' };
  const run = async (...args: string[]) => {
    const result = await execute(executable, [entry, ...args, '--home', home], {
      env,
      timeout: 12000,
    });
    return { ...result, value: JSON.parse(result.stdout) };
  };
  const recordPath = path.join(home, 'server.json');
  const record = () => JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  async function stop() {
    const result = (await run('stop')).value;
    await until(
      () => !fs.existsSync(recordPath),
      'Server must release the data directory',
    );
    return result;
  }
  return { run, record, stop };
}

export function sourceFixture(root: string, name = 'index.html') {
  const artifacts = path.join(root, 'artifacts');
  fs.mkdirSync(artifacts, { recursive: true });
  const source = path.join(artifacts, name);
  fs.writeFileSync(source, '<!doctype html><h1 id="title">CLI test</h1>');
  return source;
}

/** An app on one loopback address. An app on `::1` is reachable as `localhost`. */
export async function loopback(handler: RequestListener, host = '127.0.0.1') {
  const server = http.createServer(handler);
  server.listen(0, host);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    server,
    origin: `http://${host === '::1' ? 'localhost' : host}:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function agentClient({
  origin,
  token,
}: {
  origin: string;
  token: string;
}) {
  return createClient({ origin, auth: { role: 'agent', token } });
}

export function ownerClient(opened: OpenedSession) {
  const { origin, hash } = new URL(opened.url);
  const key = hash.slice(1);
  return {
    origin,
    key,
    client: createClient({ origin, auth: { role: 'owner', key } }),
  };
}

export async function opened(
  events: AsyncIterable<WaitEvent>,
): Promise<OpenOnlyResult> {
  const frames = await Array.fromAsync(events);
  assert.equal(frames[0]?.event, 'opened');
  const final = frames[1];
  assert.ok(final?.event === 'result' && 'url' in final.result);
  assert.equal(frames.length, 2);
  return final.result;
}

export function sampleReview(source: string, revision = 'revision') {
  return {
    tool: 'comment',
    context: { page: source, revision },
    targets: [{ id: 'title', selector: '#title', text: 'CLI test' }],
    summary: { title: 'Comment', items: [], comment: 'Revise the headline.' },
    changes: [],
  };
}

/** A legacy draft, unfinished receipt, and completed feedback in both old formats. */
export function legacyFile(
  format: 4 | 5,
  source: {
    kind: 'file' | 'url';
    value: string;
    root?: string;
    network: boolean;
  },
  id: string,
) {
  const legacyTarget = {
    id: 'title',
    selector: 'h1',
    text: 'Original',
    textNode: 2,
    url: source.value,
    anchor: { quote: 'Original', prefix: 'A' },
    coordinates: { x: 4, y: 8, space: 'element' },
  };
  const legacyEdit = {
    kind: 'edit',
    data: { before: 'Original', after: 'Replacement', extra: 'Unused' },
    target: legacyTarget,
    comment: 'Change wording',
  };
  const targetlessEdit = { kind: 'edit', data: legacyEdit.data };
  const createdAt = '2026-11-30T10:00:00.000Z';
  const marker = { x: 0, y: 13 };
  const local = { caption: 'Private marker caption' };
  const pendingId = 'a67f9a81-b1a9-4130-9ca9-a7839deb3f13';
  const legacyData = { note: null, answers: [true, 2] };
  const customTarget = { selector: 'p', anchor: { offset: 1 } };
  const pagePath = '/details.html?preview=1';
  const legacyComment = {
    kind: 'comment',
    comment: 'Comment on details',
    target: { anchor: { start: -1, quote: 42 } },
  };
  const file = {
    format,
    session: {
      id,
      title: 'Index',
      source,
      sessionKey: 'legacy-secret',
      revision: 'r8',
      pagePath,
      ended: false,
      createdAt,
      pending: [
        {
          review: { ...legacyEdit, id: pendingId },
          revision: 'r6',
          key: 'edit-form',
          ...(format === 5
            ? { marker, local }
            : { local: { marker, ...local } }),
        },
        {
          review: {
            id: 'legacy-form',
            kind: 'unknown-tool',
            data: legacyData,
            target: customTarget,
          },
          revision: 'r7',
          ...(format === 4 ? { local: { marker } } : {}),
        },
        {
          review: { ...legacyComment, id: 'pending-comment' },
          revision: 'r8',
        },
        {
          review: { ...targetlessEdit, id: 'pending-targetless-edit' },
          revision: 'r8',
        },
      ],
      instruction: 'Saved instruction',
      feedback: [
        {
          id: 'old-feedback',
          status: 'completed',
          deliveries: 1,
          revision: 'r1',
          reviews: [
            {
              ...legacyEdit,
              id: 'cleared-review',
              comment: 'Already completed',
            },
          ],
        },
        {
          id: 'sent-feedback',
          status: 'delivered',
          deliveries: 1,
          revision: 'r8',
          instruction: 'Outstanding instruction',
          reviews: [
            { ...legacyEdit, id: 'sent-edit' },
            { ...legacyComment, id: 'sent-comment' },
            { ...targetlessEdit, id: 'sent-targetless-edit' },
          ],
        },
      ],
      delivery: {
        receipt: 'outstanding',
        feedbackIds: ['sent-feedback'],
        started: true,
      },
      completed: ['already-completed'],
    },
  };
  return {
    file,
    legacyTarget,
    createdAt,
    marker,
    local,
    pendingId,
    legacyData,
    customTarget,
    pagePath,
  };
}
