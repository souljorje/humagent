import type { WebSocketRoute } from '@playwright/test';

import {
  LIVE_HEARTBEAT_MS,
  LIVE_PATH,
  type LiveMessage,
  type OpenOnlyResult,
  RPC_PATH,
} from '../../src/protocol';
import { version } from '../../src/server/version';
import { expect, test } from './fixtures';

test('the live client backs off, reconnects on a snapshot, and stops on refusal', async ({
  page,
  humagent,
}) => {
  const opened = await humagent
    .run('demo', '--no-open')
    .result<OpenOnlyResult>();
  await page.addInitScript(() => {
    Math.random = () => 0.25;
  });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 5000));

  const sockets: WebSocketRoute[] = [];
  let probes = 0;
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

  await page.goto(opened.url);
  await expect.poll(() => sockets.length).toBe(1);
  await expect(page.getByText('Connecting…')).toBeVisible();
  sockets[0].send(JSON.stringify({ event: 'heartbeat' }));
  await expect(page.getByText('Connecting…')).toBeVisible();
  sockets[0].send(JSON.stringify(snapshot));
  await humagent.ready();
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
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Send', exact: true }),
  ).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(panel.getByRole('alert')).toHaveText(
    'Reconnect before trying again.',
  );
  let draftRequests = 0;
  await page.route(`**${RPC_PATH}/saveDraft`, (route) => {
    draftRequests++;
    return route.continue();
  });
  await instruction.press('Control+Enter');
  await expect(panel.getByRole('alert')).toHaveText(
    'Reconnect before trying again.',
  );
  await editor.press('Enter');
  await expect(editor).toHaveText('A new headline');
  await expect(save).toBeDisabled();
  expect(draftRequests).toBe(0);

  const delays = [1000, 2000, 5000, 10000, 15000];
  for (const [index, delay] of delays.entries()) {
    if (index > 0) sockets[index].close({ code: 1012 });
    await expect.poll(() => probes).toBe(index + 1);
    await expect(page.getByText('Reconnecting…')).toBeVisible();
    await page.clock.runFor(delay - 1);
    expect(sockets).toHaveLength(index + 1);
    await page.clock.runFor(1);
    await expect.poll(() => sockets.length).toBe(index + 2);
  }

  sockets[delays.length].send(JSON.stringify(snapshot));
  await humagent.ready();
  await expect(save).toBeEnabled();
  await editor.press('Escape');
  sockets[delays.length].close({ code: 1012 });
  await expect.poll(() => probes).toBe(delays.length + 1);
  await page.clock.runFor(999);
  expect(sockets).toHaveLength(delays.length + 1);
  await page.clock.runFor(1);
  await expect.poll(() => sockets.length).toBe(delays.length + 2);

  sockets[delays.length + 1].close({ code: 1008 });
  await expect(page.getByText('Disconnected', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    'Session access refused. Open the private link again.',
  );
  await page.clock.runFor(30000);
  expect(sockets).toHaveLength(delays.length + 2);
});
