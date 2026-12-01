import type { WebSocketRoute } from '@playwright/test';

import {
  LIVE_HEARTBEAT_MS,
  LIVE_PATH,
  type LiveMessage,
  type OpenOnlyResult,
  RPC_PATH,
} from '../../src/protocol';
import { version } from '../../src/server/version';
import { ownerClient } from '../fixtures';
import { expect, test } from './fixtures';

test('the live client backs off, retries, reconnects on a snapshot, and stops on refusal, a new version, and a gone session', async ({
  page,
  humagent,
}) => {
  const opened = await humagent
    .run('demo', '--no-open')
    .result<OpenOnlyResult>();
  const long = 'x'.repeat(501);
  const data = {
    [long]: [long],
    ...Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => ['field' + index, index]),
    ),
  };
  await page.addInitScript((data) => {
    Math.random = () => 0.25;
    document.addEventListener('DOMContentLoaded', () => {
      const result = document.querySelector('[data-submit-result]');
      if (!result || sessionStorage.getItem('early-submission')) return;
      sessionStorage.setItem('early-submission', 'started');
      if (!window.humagent) {
        result.textContent = 'Page API unavailable.';
        return;
      }
      result.textContent = 'Waiting to save';
      window.humagent.submit({ data }).then(
        (id) => {
          result.textContent = 'Saved draft ' + id;
        },
        (error: Error) => {
          result.textContent = error.message;
        },
      );
    });
  }, data);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 5000));

  const sockets: WebSocketRoute[] = [];
  let probes = 0;
  let draftRequests = 0;
  await page.route(`**${RPC_PATH}/saveDraft`, (route) => {
    draftRequests++;
    return route.continue();
  });
  await page.routeWebSocket(`**${LIVE_PATH}`, (socket) => {
    sockets.push(socket);
  });
  await page.route(`**${RPC_PATH}/view`, async (route) => {
    probes++;
    await route.continue();
  });
  const snapshot: LiveMessage = {
    event: 'snapshot',
    serverVersion: version,
    version: 0,
    session: {
      id: opened.session,
      source: opened.source,
      title: 'Humagent demo',
      createdAt: 0,
      ended: false,
      instruction: '',
      pending: [],
      sent: [],
    },
  };

  const brief = Promise.withResolvers<void>();
  await page.route(
    /\/assets\/brief-.*\.js$/,
    async (route) => {
      await brief.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const early = page.locator('[data-submit-result]');
  try {
    await page.goto(opened.url, { waitUntil: 'domcontentloaded' });
    await expect(early).toHaveText('Waiting to save');
    expect(sockets).toHaveLength(0);
  } finally {
    brief.resolve();
  }
  await expect.poll(() => sockets.length).toBe(1);
  await expect(page.getByText('Connecting…', { exact: true })).toBeVisible();
  sockets[0].send(JSON.stringify({ event: 'heartbeat' }));
  await expect(page.getByText('Connecting…', { exact: true })).toBeVisible();
  await expect(early).toHaveText('Waiting to save');
  expect(draftRequests).toBe(0);
  sockets[0].send(JSON.stringify(snapshot));
  await humagent.ready();
  await expect(early).toHaveText(/^Saved draft \S+$/);
  const { client } = ownerClient(opened);
  const saved = (await client.view({})).session.pending;
  expect(saved).toHaveLength(1);
  expect(await early.textContent()).toBe('Saved draft ' + saved[0].id);
  expect(saved[0].data).toEqual(data);
  expect(saved[0].summary.items).toHaveLength(100);
  expect(saved[0].summary.items[0].label).toHaveLength(500);
  expect(saved[0].summary.items[0].value).toHaveLength(500);
  await page.clock.runFor(LIVE_HEARTBEAT_MS);
  sockets[0].send(JSON.stringify({ event: 'heartbeat' }));
  await page.clock.runFor(2 * LIVE_HEARTBEAT_MS - 1);
  await humagent.ready();
  expect(probes).toBe(0);
  const instruction = page.getByRole('textbox', { name: 'Instruction' });
  await instruction.fill('Recheck the demo.');
  await page.locator('#headline').dispatchEvent('dblclick');
  const editor = page.getByRole('textbox', { name: 'Edit text' });
  const panel = page.getByRole('dialog', { name: 'Text edit' });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await editor.fill('A new headline');
  await expect(save).toBeEnabled();
  await page.clock.runFor(1);
  const banner = page.getByText('Connection lost. Reconnecting…');
  const retry = page.getByRole('button', { name: 'Retry' });
  await expect(banner).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Send', exact: true }),
  ).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(panel.getByRole('alert')).toHaveText(
    'Reconnect before trying again.',
  );
  const refused = await page.evaluate(() =>
    window.humagent!.submit({ data: { reason: 'Offline' } }).then(
      () => '',
      (error: Error) => error.message,
    ),
  );
  expect(refused).toBe('Reconnect before trying again.');
  await instruction.press('Control+Enter');
  await expect(panel.getByRole('alert')).toHaveText(
    'Reconnect before trying again.',
  );
  await editor.press('Enter');
  await expect(editor).toHaveText('A new headline');
  await expect(save).toBeDisabled();
  expect(draftRequests).toBe(1);

  const delays = [1000, 2000, 5000, 10000, 15000];
  for (const [index, delay] of delays.entries()) {
    if (index > 0) sockets[index].close({ code: 1012 });
    await expect.poll(() => probes).toBe(index + 1);
    await expect(banner).toBeVisible();
    await page.clock.runFor(delay - 1);
    expect(sockets).toHaveLength(index + 1);
    await page.clock.runFor(1);
    await expect.poll(() => sockets.length).toBe(index + 2);
  }

  sockets[delays.length].send(JSON.stringify(snapshot));
  await humagent.ready();
  await expect(banner).toBeHidden();
  await expect(save).toBeEnabled();
  await editor.press('Escape');
  const toolbar = page.getByRole('toolbar');
  await toolbar.getByRole('button', { name: 'Select' }).click();
  const textTool = toolbar.getByRole('button', { name: 'Text edit' });
  await textTool.click();
  await expect(textTool).toHaveAttribute('aria-pressed', 'true');
  sockets[delays.length].close({ code: 1012 });
  await expect.poll(() => probes).toBe(delays.length + 1);
  await expect(banner).toBeVisible();
  await page.locator('#headline').click({ modifiers: ['Shift'] });
  await page.locator('#controls-title').click({ modifiers: ['Shift'] });
  await expect(toolbar.getByRole('status')).toHaveText('Click an element');
  await toolbar.getByRole('button', { name: 'Browse' }).click();
  // Retry opens a socket before the back-off delay ends.
  await retry.click();
  await expect.poll(() => sockets.length).toBe(delays.length + 2);
  sockets[delays.length + 1].send(JSON.stringify(snapshot));
  await humagent.ready();
  await expect(banner).toBeHidden();
  sockets[delays.length + 1].close({ code: 1012 });
  await expect.poll(() => probes).toBe(delays.length + 2);
  await page.clock.runFor(999);
  expect(sockets).toHaveLength(delays.length + 2);
  await page.clock.runFor(1);
  await expect.poll(() => sockets.length).toBe(delays.length + 3);

  sockets[delays.length + 2].close({ code: 1008 });
  await expect(page.getByText('Disconnected', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    'Session access refused. Open the private link again.',
  );
  await expect(retry).toBeHidden();
  await page.clock.runFor(30000);
  expect(sockets).toHaveLength(delays.length + 3);

  // A snapshot from another server version stops the connection.
  await page.reload();
  await expect.poll(() => sockets.length).toBe(delays.length + 4);
  sockets[delays.length + 3].send(
    JSON.stringify({ ...snapshot, serverVersion: version + '-next' }),
  );
  await expect(page.getByText('Disconnected', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    'Humagent was updated. Reload the page.',
  );
  await expect(retry).toBeHidden();
  await page.clock.runFor(30000);
  expect(sockets).toHaveLength(delays.length + 4);

  // The view probe of a gone session answers 404.
  await page.route(`**${RPC_PATH}/view`, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'NOT_FOUND',
        message: 'Session not found.',
      }),
    }),
  );
  await page.reload();
  await expect.poll(() => sockets.length).toBe(delays.length + 5);
  sockets[delays.length + 4].send(JSON.stringify(snapshot));
  await humagent.ready();
  sockets[delays.length + 4].close({ code: 1012 });
  await expect(page.getByText('Disconnected', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    'This session no longer exists.',
  );
  await expect(retry).toBeHidden();
  await page.clock.runFor(30000);
  expect(sockets).toHaveLength(delays.length + 5);

  // A failed demo import also settles an early submission.
  await page.evaluate(() => sessionStorage.removeItem('early-submission'));
  const failedImport = Promise.withResolvers<void>();
  await page.route(
    /\/assets\/brief-.*\.js$/,
    async (route) => {
      await failedImport.promise;
      await route.abort();
    },
    { times: 1 },
  );
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(early).toHaveText('Waiting to save');
  } finally {
    failedImport.resolve();
  }
  await expect(early).toHaveText('Humagent could not start. Reload the page.');
  expect(sockets).toHaveLength(delays.length + 5);
  expect(draftRequests).toBe(1);
});
