import type { Page, WebSocketRoute } from '@playwright/test';

import {
  LIVE_HEARTBEAT_MS,
  LIVE_PATH,
  type LiveMessage,
  type OpenOnlyResult,
  RPC_PATH,
  type WaitResult,
} from '../../src/protocol';
import { version } from '../../src/server/version';
import { ownerClient } from '../fixtures';
import {
  expect,
  feedbackComposer,
  openComposer,
  test,
  toggle,
} from './fixtures';

async function expectStopped(
  page: Page,
  sockets: readonly WebSocketRoute[],
  message: string,
) {
  await expect(feedbackComposer(page)).toHaveAttribute(
    'data-connection',
    'stopped',
  );
  await expect(feedbackComposer(page).getByRole('alert')).toHaveText(message);
  await expect(page.getByRole('button', { name: 'Retry' })).toBeHidden();
  const count = sockets.length;
  await page.clock.runFor(30000);
  expect(sockets).toHaveLength(count);
}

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
  let instructionRequests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith(RPC_PATH + '/setInstruction'))
      instructionRequests++;
  });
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
    agent: 'idle',
    canSend: false,
    session: {
      id: opened.session,
      source: opened.source,
      title: 'Humagent demo',
      createdAt: 0,
      ended: false,
      hasUnfinishedFeedback: false,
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
  await openComposer(page);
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
  await page.locator('#headline').dblclick({ position: { x: 24, y: 12 } });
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
    if (index > 0) sockets.at(-1)!.close({ code: 1012 });
    await expect.poll(() => probes).toBe(index + 1);
    await expect(banner).toBeVisible();
    await page.clock.runFor(delay - 1);
    expect(sockets).toHaveLength(index + 1);
    await page.clock.runFor(1);
    await expect.poll(() => sockets.length).toBe(index + 2);
  }

  // The early submission already returned a newer version than this frame.
  sockets.at(-1)!.send(
    JSON.stringify({
      ...snapshot,
      session: { ...snapshot.session, ended: true },
    } satisfies LiveMessage),
  );
  await humagent.ready();
  await expect(banner).toBeHidden();
  await expect(
    page.getByRole('checkbox', { name: /Page submission/ }),
  ).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(instruction).toHaveValue('Recheck the demo.');
  await expect(page.getByText('Not saved', { exact: true })).toHaveText(
    'Not saved',
  );
  expect(instructionRequests).toBe(0);
  await editor.press('Escape');
  sockets.at(-1)!.close({ code: 1012 });
  await expect.poll(() => probes).toBe(delays.length + 1);
  await expect(banner).toBeVisible();
  await page.locator('#headline').click({ modifiers: ['Shift'] });
  await page.locator('#controls-title').click({ modifiers: ['Shift'] });
  await expect(panel).toBeHidden();
  await toggle(page).click();
  // Retry opens a socket before the back-off delay ends.
  await retry.click();
  await expect.poll(() => sockets.length).toBe(delays.length + 2);
  sockets.at(-1)!.send(JSON.stringify(snapshot));
  await humagent.ready();
  await expect(banner).toBeHidden();
  sockets.at(-1)!.close({ code: 1012 });
  await expect.poll(() => probes).toBe(delays.length + 2);
  await page.clock.runFor(999);
  expect(sockets).toHaveLength(delays.length + 2);
  await page.clock.runFor(1);
  await expect.poll(() => sockets.length).toBe(delays.length + 3);

  sockets.at(-1)!.close({ code: 1008 });
  await expectStopped(
    page,
    sockets,
    'Session access refused. Open the private link again.',
  );

  // Detect the changed version even if the server uses the old frame shape.
  await page.reload();
  await expect.poll(() => sockets.length).toBe(delays.length + 4);
  sockets.at(-1)!.send(
    JSON.stringify({
      event: snapshot.event,
      version: snapshot.version,
      session: { ...snapshot.session, hasUnfinishedFeedback: undefined },
      serverVersion: version + '-next',
    }),
  );
  await expectStopped(page, sockets, 'Humagent was updated. Reload the page.');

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
  sockets.at(-1)!.send(JSON.stringify(snapshot));
  await humagent.ready();
  sockets.at(-1)!.close({ code: 1012 });
  await expectStopped(page, sockets, 'This session no longer exists.');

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

test('End keeps the owner connected until feedback completes and stops even if the final frame is lost', async ({
  page,
  humagent,
}) => {
  let holdEnd = true;
  const endFrame = Promise.withResolvers<void>();
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(`**${LIVE_PATH}`, (socket) => {
    sockets.push(socket);
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const message = JSON.parse(String(data)) as LiveMessage;
      if (holdEnd && message.event === 'snapshot' && message.session.ended) {
        endFrame.resolve();
        return;
      }
      socket.send(data);
    });
  });
  const opened = await humagent.demo();
  await openComposer(page);
  const source = opened.source.value;
  const composer = page.getByRole('region', { name: 'Feedback composer' });
  const instruction = composer.getByRole('textbox', { name: 'Instruction' });
  await instruction.fill('Review the demo.');
  const receive = await humagent.wait(source);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  const delivery = await receive();
  if (!('receipt' in delivery)) throw new Error('Missing receipt');
  expect(delivery.feedback).toMatchObject([
    { instruction: 'Review the demo.', reviews: [] },
  ]);

  const end = composer.getByRole('button', { name: 'End session' });
  const question = composer.getByRole('group', { name: 'End session' });
  await end.click();
  await question.getByRole('button', { name: 'End session' }).click();
  await endFrame.promise;
  // The HTTP reply locks the UI before any ended snapshot reaches this socket.
  await expect(composer.getByRole('alert')).toHaveText('Session ended.');
  await expect(instruction).toBeDisabled();
  await humagent.ready();

  holdEnd = false;
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(composer.getByRole('alert')).toHaveText('Session ended.');
  await expect(instruction).toBeDisabled();
  const done = await humagent
    .run('wait', source, '--done', delivery.receipt, '--no-open')
    .result<WaitResult>();
  expect(done).toEqual({ status: 'ended', session: opened.session });
  await expect(feedbackComposer(page)).toHaveAttribute(
    'data-connection',
    'stopped',
  );
  await expect(composer.getByRole('alert')).toHaveText('Session ended.');

  // A terminal End reply must stop retries even when the access probe is unavailable.
  holdEnd = true;
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 5000));
  await humagent.demo();
  await openComposer(page);
  const viewPath = `**${RPC_PATH}/view`;
  await page.route(viewPath, (route) => route.abort());
  const terminalReply = Promise.withResolvers<void>();
  const replyReady = Promise.withResolvers<void>();
  await page.route(
    `**${RPC_PATH}/endSession`,
    async (route) => {
      const response = await route.fetch();
      replyReady.resolve();
      await terminalReply.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await end.click();
    await question.getByRole('button', { name: 'End session' }).click();
    await replyReady.promise;
    await expect(
      page.getByText('Connection lost. Reconnecting…'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
    const count = sockets.length;
    await page.clock.runFor(1000);
    await expect.poll(() => sockets.length).toBe(count + 1);
  } finally {
    terminalReply.resolve();
  }
  await expectStopped(page, sockets, 'Session ended.');
  await page.unroute(viewPath);

  // The closed listener cannot confirm End when both messages are lost.
  await humagent.demo();
  await openComposer(page);
  let endStatus: number | undefined;
  await page.route(`**${RPC_PATH}/endSession`, async (route) => {
    endStatus = (await route.fetch()).status();
    await route.abort();
  });
  const failedProbe = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith(RPC_PATH + '/view'),
  );
  await end.click();
  await question.getByRole('button', { name: 'End session' }).click();
  await expect.poll(() => endStatus).toBe(200);
  expect((await failedProbe).failure()?.errorText).toBe(
    'net::ERR_CONNECTION_REFUSED',
  );
  await expect(page.getByText('Connection lost. Reconnecting…')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(page.getByText('Session ended.', { exact: true })).toBeHidden();
});
