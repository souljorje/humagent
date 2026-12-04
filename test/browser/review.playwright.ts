import fs from 'node:fs';

import type { WaitResult } from '@humagent/contracts/wire';
import type { Page } from '@playwright/test';

import { loopback } from '../fixtures';
import {
  comment,
  composer,
  draftRow,
  expect,
  openComposer,
  sendButton,
  test,
} from './fixtures';

function delivered(result: WaitResult) {
  if (result.status !== 'feedback') throw new Error('Expected feedback');
  return result;
}

const instructionField = (page: Page) =>
  composer(page).getByRole('textbox', { name: 'Instruction' });

test('one Send delivers a comment on two elements, a text edit, form answers, and an instruction', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.open(['demo'], (file) => {
    const html = fs.readFileSync(file, 'utf8');
    const notes = '<label>Notes <textarea name="notes"></textarea></label>';
    fs.writeFileSync(file, html.replace('</form>', notes + '</form>'));
  });
  const source = opened.source.value;
  const form = page.getByRole('form', { name: 'Build interactive plan' });
  await form.getByRole('radio', { name: 'Split' }).check();
  await form.getByRole('radio', { name: 'Outline' }).check();
  const cta = await page.locator('.mock-cta').textContent();
  await comment(page, 'Make these match.', '#mock-headline', '.mock-cta');
  await expect(
    page.getByRole('switch', { name: 'Live confirmation' }),
  ).not.toBeChecked();

  const headline = page.locator('#headline');
  const before = await headline.textContent();
  await headline.dblclick({ position: { x: 24, y: 12 } });
  const editor = page.getByRole('textbox', { name: 'Edit text', exact: true });
  await editor.fill('First wording');
  await page
    .getByRole('dialog', { name: /Text edit$/ })
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await draftRow(page, 'First wording')
    .getByRole('button', { name: /Edit review/ })
    .click();
  await editor.fill('A clearer headline');
  await editor.press('Enter');

  await instructionField(page).fill('Apply these together.');
  // Send waits for the save in flight and delivers the latest answer.
  await form.getByRole('textbox', { name: 'Notes' }).fill('Latest note');
  await sendButton(page).click();

  const delivery = delivered(await (await humagent.wait(source))());
  expect(
    delivery.items.find((item) => item.kind === 'instruction')?.content.text,
  ).toBe('Apply these together.');
  const reviews = Object.fromEntries(
    delivery.items.flatMap((item) =>
      item.kind === 'review' ? [[item.content.tool, item]] : [],
    ),
  );
  expect(Object.keys(reviews).sort()).toEqual(['comment', 'form', 'text-edit']);
  expect(reviews.comment.content.summary.comment).toBe('Make these match.');
  expect(reviews.comment.content.targets.map(({ text }) => text)).toEqual([
    'Ship your next idea faster.',
    cta,
  ]);
  expect(reviews['text-edit'].content.changes).toMatchObject([
    { type: 'text', oldValue: before, value: 'A clearer headline' },
  ]);
  expect(reviews.form.content.data).toMatchObject({
    layout: 'split',
    button: 'outline',
    notes: 'Latest note',
  });

  const report = (item: string, state: string, response: string) =>
    humagent
      .run(
        'report',
        opened.artifact,
        '--attempt',
        delivery.attempt,
        '--receipt',
        delivery.receipt,
        '--item',
        item,
        '--state',
        state,
        '--response-text',
        response,
        ...(state === 'blocked' ? ['--action', 'human'] : []),
      )
      .result();
  await report(reviews.comment.id, 'completed', 'Aligned.');
  await report(reviews['text-edit'].id, 'blocked', 'Which wording?');
  await report(reviews.form.id, 'failed', 'Missing data.');
  await humagent
    .run('wait', source, '--no-wait', '--done', delivery.receipt)
    .result();

  await humagent.open(['demo']);
  await openComposer(page);
  const results = composer(page).getByRole('region', {
    name: 'Feedback outcomes',
  });
  await expect(results.getByText('Outcomes (4/4)')).toBeVisible();
  await results.getByRole('button', { name: /Blocked/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Which wording/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Reply', exact: true }).click();
  const reply = page.getByRole('textbox', { name: 'Comment' });
  await reply.fill('Use the short headline.');
  await reply.press('Enter');
  await expect(reply).toBeHidden();

  await expect(results.getByRole('button', { name: /Blocked/ })).toHaveCount(0);
  const receive = await humagent.wait(source, '--attempt', delivery.attempt);
  const next = delivered(await receive());
  expect(next.items[0]).toMatchObject({
    id: reviews['text-edit'].id,
    conversation: [
      { kind: 'response', text: 'Which wording?' },
      { kind: 'clarification', text: 'Use the short headline.' },
    ],
  });

  await results.getByRole('button', { name: /· Completed$/ }).click();
  await dialog.getByRole('button', { name: 'Reply with review' }).click();
  await reply.fill('Match their colors too.');
  await reply.press('Enter');
  await sendButton(page).click();
  const related = delivered(
    await (
      await humagent.wait(source, '--attempt', delivery.attempt)
    )(),
  );
  expect(related.items[0]?.content).toMatchObject({
    relatedTo: reviews.comment.id,
    targets: [{ id: 'mock-headline' }, { text: cta }],
  });

  await results.getByRole('button', { name: 'Clear completed' }).click();
  await expect(results.getByRole('button', { name: /Completed/ })).toHaveCount(
    0,
  );
  await expect(results.getByRole('button', { name: /Failed/ })).toBeVisible();
});

test('Live mode survives reload and restart, while forms and instructions wait for Send', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.open(['demo']);
  await comment(page, 'Keep this draft.', '#headline');
  const mode = page.getByRole('switch', { name: 'Live confirmation' });
  await mode.click();
  await expect(mode).toBeChecked();
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(mode).toBeChecked();
  await expect(draftRow(page, 'Keep this draft.')).toBeVisible();

  const headline = page.locator('#headline');
  const editor = page.getByRole('textbox', { name: 'Edit text', exact: true });
  await instructionField(page).fill('Use these answers.');
  await headline.dblclick({ position: { x: 24, y: 12 } });
  await editor.fill('Live headline');
  await page.getByRole('button', { name: 'Confirm and send' }).click();
  await expect(editor).toBeHidden();
  await headline.dblclick({ position: { x: 100, y: 12 } });
  await editor.fill('Cancel this preview');
  await editor.press('Escape');
  await expect(headline).toHaveText('Live headline');
  await page.getByRole('button', { name: 'Give feedback' }).click();
  await page.getByRole('radio', { name: 'Split' }).check();
  await openComposer(page);
  const live = delivered(await (await humagent.wait(opened.artifact))());
  expect(live.submissions[0].instruction).toBeUndefined();
  expect(live.items.map(({ content }) => content)).toMatchObject([
    { tool: 'text-edit' },
  ]);

  const receive = await humagent.wait(opened.artifact, '--done', live.receipt);
  await sendButton(page).click();
  const { items } = delivered(await receive());
  expect(items.find((item) => item.kind === 'instruction')?.content.text).toBe(
    'Use these answers.',
  );
  expect(
    items.some(
      (item) => item.kind === 'review' && item.content.tool === 'form',
    ),
  ).toBe(true);

  await humagent.stop();
  await humagent.open(['demo']);
  await openComposer(page);
  await expect(mode).toBeChecked();
});

test('a source change reloads the page after an open editor closes, a draft whose element is gone stays pending, and Send delivers the others', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.open(['demo']);
  const source = opened.source.value;
  await comment(page, 'This element goes.', '#mock-headline');
  await comment(page, 'This element stays.', '#headline');
  // An open editor with input delays the reload after the file changes.
  await page.locator('.mock-cta').click();
  const field = page
    .getByRole('dialog')
    .getByRole('textbox', { name: 'Comment' });
  await field.fill('Not saved yet.');
  const reloaded = page.waitForEvent('load');
  const html = fs.readFileSync(source, 'utf8');
  fs.writeFileSync(
    source,
    html.replace(/<h3 id="mock-headline">.*?<\/h3>/, ''),
  );
  await page.waitForTimeout(2500);
  await expect(field).toHaveValue('Not saved yet.');
  await field.press('Escape');
  await reloaded;
  await humagent.ready();
  await openComposer(page);
  const gone = draftRow(page, 'This element goes.');
  await expect(gone.getByText('Not found on this page')).toBeVisible();

  const receive = await humagent.wait(source);
  await sendButton(page).click();
  const delivery = delivered(await receive());
  expect(
    delivery.items.flatMap((item) =>
      item.kind === 'review' ? [item.content.summary.comment] : [],
    ),
  ).toEqual(['This element stays.']);
  await expect(gone.getByText('Not found on this page')).toBeVisible();
});

test('a draft on a local app, served through the proxy, reaches the agent', async ({
  page,
  humagent,
}) => {
  const app = await loopback((_, response) =>
    response
      .setHeader('content-type', 'text/html')
      .end(
        '<!doctype html><title>App</title><h1 id="app-title">Local app</h1>',
      ),
  );
  try {
    const source = app.origin + '/';
    await humagent.open(['wait', source, '--no-wait']);
    expect(new URL(page.url()).origin).not.toBe(app.origin);
    await comment(page, 'Rename the app.', '#app-title');
    const receive = await humagent.wait(source);
    await sendButton(page).click();
    const [review] = delivered(await receive()).items;
    expect(review.content).toMatchObject({
      context: { page: source.replace('127.0.0.1', 'localhost') },
      summary: { comment: 'Rename the app.' },
      targets: [{ id: 'app-title', text: 'Local app' }],
    });
  } finally {
    await app.close();
  }
});
