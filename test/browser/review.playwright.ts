import fs from 'node:fs';

import type { WaitResult } from '../../src/protocol';
import { loopback } from '../fixtures';
import {
  comment,
  composer,
  draftRow,
  expect,
  markers,
  openComposer,
  sendButton,
  test,
} from './fixtures';

function delivered(result: WaitResult) {
  if (!('receipt' in result)) throw new Error('Expected feedback');
  return result;
}

test('one Send delivers a comment on two elements, a text edit, form answers, and an instruction', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.open(['demo'], (file) =>
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, 'utf8')
        .replace(
          '</form>',
          '<label>Notes <textarea name="notes"></textarea></label></form>',
        ),
    ),
  );
  const source = opened.source.value;
  // Browse mode lets the page take clicks.
  const form = page.getByRole('form', { name: 'Build interactive plan' });
  await form.getByRole('radio', { name: 'Split' }).check();
  await form.getByRole('radio', { name: 'Outline' }).check();
  await comment(page, 'Make these match.', '#mock-headline', '.mock-cta');

  const headline = page.locator('#headline');
  const before = await headline.textContent();
  await headline.dblclick({ position: { x: 24, y: 12 } });
  const editor = page.getByRole('textbox', { name: 'Edit text', exact: true });
  await editor.fill('A clearer headline');
  await page
    .getByRole('dialog', { name: /Text edit$/ })
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(headline).toHaveText('A clearer headline');

  await composer(page)
    .getByRole('textbox', { name: 'Instruction' })
    .fill('Apply these together.');
  const receive = await humagent.wait(source);
  await expect(sendButton(page)).toBeEnabled();
  await expect(markers(page)).toHaveCount(2);
  // Send waits for the save in flight and delivers the latest answer.
  await form.getByRole('textbox', { name: 'Notes' }).fill('Latest note');
  await sendButton(page).click();

  const delivery = delivered(await receive());
  expect(delivery.feedback).toHaveLength(1);
  const [batch] = delivery.feedback;
  expect(batch.instruction).toBe('Apply these together.');
  const reviews = Object.fromEntries(
    batch.reviews.map((review) => [review.tool, review]),
  );
  expect(Object.keys(reviews).sort()).toEqual(['comment', 'form', 'text-edit']);
  expect(reviews.comment.summary.comment).toBe('Make these match.');
  expect(reviews.comment.targets.map(({ text }) => text)).toEqual([
    'Ship your next idea faster.',
    await page.locator('.mock-cta').textContent(),
  ]);
  expect(reviews['text-edit'].changes).toMatchObject([
    { type: 'text', oldValue: before, value: 'A clearer headline' },
  ]);
  expect(reviews.form.data).toMatchObject({
    layout: 'split',
    button: 'outline',
    notes: 'Latest note',
  });

  await humagent.wait(source, '--done', delivery.receipt);
  await expect(markers(page)).toHaveCount(0);
  await expect(composer(page).getByRole('listitem')).toHaveCount(0);
});

test('Send needs a connected agent, and End ends the session', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.open(['demo']);
  await openComposer(page);
  await composer(page)
    .getByRole('textbox', { name: 'Instruction' })
    .fill('Review this.');
  await expect(sendButton(page)).toBeDisabled();
  const ended = await humagent.wait(opened.source.value);
  await expect(sendButton(page)).toBeEnabled();

  const end = composer(page).getByRole('button', { name: 'End session' });
  await end.click();
  await composer(page)
    .getByRole('group', { name: 'End session' })
    .getByRole('button', { name: 'End session' })
    .click();
  expect(await ended()).toEqual({ status: 'ended', session: opened.session });
  await expect(end).toBeDisabled();
});

test('the owner can save after a concurrent deletion, and the draft survives a reload and restart', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.open(['demo']);
  await comment(page, 'Remove this draft.', '#headline');
  const other = await page.context().newPage();
  await other.goto(opened.url);
  await openComposer(other);
  const otherRow = draftRow(other, 'Remove this draft.');
  await expect(otherRow).toBeVisible();
  // Let the other tab delete the draft while this tab's delete is in flight.
  await page.route(
    '**/__humagent/rpc/removeDraft',
    async (route) => {
      await otherRow.getByRole('button', { name: 'Delete review 1' }).click();
      await expect(otherRow).toHaveCount(0);
      await route.continue();
    },
    { times: 1 },
  );
  await draftRow(page, 'Remove this draft.')
    .getByRole('button', { name: 'Delete review 1' })
    .click();
  await expect(
    composer(page).getByText('DRAFT_NOT_FOUND: Draft not found'),
  ).toBeVisible();
  await humagent.ready();
  await comment(page, 'Keep this draft.', '#headline');
  await expect(draftRow(other, 'Keep this draft.')).toBeVisible();
  await other.close();
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(draftRow(page, 'Keep this draft.')).toBeVisible();

  await humagent.stop();
  expect((await humagent.open(['demo'])).session).toBe(opened.session);
  await openComposer(page);
  await expect(draftRow(page, 'Keep this draft.')).toBeVisible();
  await expect(markers(page)).toHaveCount(1);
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
    delivery.feedback[0].reviews.map(({ summary }) => summary.comment),
  ).toEqual(['This element stays.']);
  await expect(draftRow(page, 'This element stays.')).toHaveCount(0);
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
    const [review] = delivered(await receive()).feedback[0].reviews;
    expect(review).toMatchObject({
      context: { page: source },
      summary: { comment: 'Rename the app.' },
      targets: [{ id: 'app-title', text: 'Local app' }],
    });
  } finally {
    await app.close();
  }
});
