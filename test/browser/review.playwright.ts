import fs from 'node:fs';

import type { WaitResult } from '@humagent/contracts/wire';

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
  if (result.status !== 'feedback') throw new Error('Expected feedback');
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
  await expect(editor).toBeHidden();
  await expect(headline).toHaveText('A clearer headline');

  await composer(page)
    .getByRole('textbox', { name: 'Instruction' })
    .fill('Apply these together.');
  await expect(sendButton(page)).toBeEnabled();
  await expect(markers(page)).toHaveCount(2);
  // Send waits for the save in flight and delivers the latest answer.
  await form.getByRole('textbox', { name: 'Notes' }).fill('Latest note');
  await sendButton(page).click();

  await expect(composer(page).getByText('Outcomes (0/4)')).toBeVisible();
  await page.goto('about:blank');
  await humagent.stop();
  const delivery = delivered(await (await humagent.wait(source))());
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
    cta,
  ]);
  expect(reviews['text-edit'].changes).toMatchObject([
    { type: 'text', oldValue: before, value: 'A clearer headline' },
  ]);
  expect(reviews.form.data).toMatchObject({
    layout: 'split',
    button: 'outline',
    notes: 'Latest note',
  });

  const report = (review: string, state: string, note: string) =>
    humagent
      .run(
        'report',
        opened.session,
        '--attempt',
        delivery.attempt,
        '--receipt',
        delivery.receipt,
        '--review',
        review,
        '--state',
        state,
        '--note',
        note,
      )
      .result();
  await report(reviews.comment.id, 'completed', 'Aligned.');
  await report(reviews['text-edit'].id, 'needs-input', 'Which wording?');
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
  await expect(
    results.getByRole('button', { name: /Comment.*Completed/ }),
  ).toBeVisible();
  await results.getByRole('button', { name: /Needs input/ }).click();
  await expect(
    page.getByRole('dialog').getByText(/Which wording/),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Reply with review' }).click();
  const reply = page.getByRole('textbox', { name: 'Comment' });
  await reply.fill('Use the short headline.');
  await reply.press('Enter');
  await sendButton(page).click();

  await results.getByRole('button', { name: 'Clear completed' }).click();
  await expect(results.getByRole('button', { name: /Completed/ })).toHaveCount(
    0,
  );
  await expect(
    results.getByRole('button', { name: /Needs input/ }),
  ).toBeVisible();
  await expect(results.getByRole('button', { name: /Failed/ })).toBeVisible();
  const next = delivered(
    await (
      await humagent.wait(source, '--attempt', delivery.attempt)
    )(),
  );
  expect(next.feedback[0]?.reviews[0]?.relatedTo).toBe(reviews['text-edit'].id);
});

test('CLI end releases a wait and keeps drafts for reopening or discard', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.open(['demo']);
  await openComposer(page);
  await composer(page)
    .getByRole('textbox', { name: 'Instruction' })
    .fill('Review this.');
  await expect(sendButton(page)).toBeEnabled();
  await expect(composer(page).getByText('Saved.', { exact: true })).toHaveCount(
    1,
  );
  await expect(composer(page).getByRole('button', { name: /End/ })).toHaveCount(
    0,
  );
  const ended = await humagent.wait(
    opened.source.value,
    '--attempt',
    'demo-attempt',
  );
  await humagent.run('end', opened.session).result();
  expect(await ended()).toEqual({ status: 'ended', session: opened.session });
  await expect(
    composer(page).getByRole('textbox', { name: 'Instruction' }),
  ).toHaveValue('Review this.');
  await expect(sendButton(page)).toBeDisabled();
  expect((await humagent.open(['demo'])).session).toBe(opened.session);
  await openComposer(page);
  await expect(sendButton(page)).toBeEnabled();
  await humagent.run('end', opened.session, '--discard').result();
  await expect(
    composer(page).getByRole('textbox', { name: 'Instruction' }),
  ).toHaveValue('');
});

test('Live and its queued review survive reload and restart, while forms and instructions wait for Send', async ({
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
  const instruction = composer(page).getByRole('textbox', {
    name: 'Instruction',
  });
  await instruction.fill('Use these answers.');
  await headline.dblclick({ position: { x: 24, y: 12 } });
  await editor.fill('Live headline');
  await page.getByRole('button', { name: 'Confirm and send' }).click();
  await expect(editor).toBeHidden();
  await expect(instruction).toHaveValue('Use these answers.');
  await headline.dblclick({ position: { x: 100, y: 12 } });
  await editor.fill('Cancel this preview');
  await editor.press('Escape');
  await expect(headline).toHaveText('Live headline');
  await page.getByRole('button', { name: 'Give feedback' }).click();
  await page.getByRole('radio', { name: 'Split' }).check();
  await openComposer(page);
  await expect(composer(page).getByText('Pending (2)')).toBeVisible();

  await humagent.stop();
  expect((await humagent.open(['demo'])).session).toBe(opened.session);
  await openComposer(page);
  await expect(mode).toBeChecked();
  await expect(headline).toHaveText('Live headline');
  const live = delivered(await (await humagent.wait(opened.session))());
  expect(live.feedback).toHaveLength(1);
  expect(live.feedback[0].instruction).toBeUndefined();
  expect(live.feedback[0].reviews.map(({ tool }) => tool)).toEqual([
    'text-edit',
  ]);

  const receive = await humagent.wait(opened.session, '--done', live.receipt);
  await sendButton(page).click();
  const [sent] = delivered(await receive()).feedback;
  expect(sent.instruction).toBe('Use these answers.');
  expect(sent.reviews.find(({ tool }) => tool === 'form')?.data).toMatchObject({
    layout: 'split',
  });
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
  await expect(
    composer(page)
      .getByRole('list', { name: 'Pending drafts' })
      .getByText('This element stays.'),
  ).toHaveCount(0);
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
      context: { page: source.replace('127.0.0.1', 'localhost') },
      summary: { comment: 'Rename the app.' },
      targets: [{ id: 'app-title', text: 'Local app' }],
    });
  } finally {
    await app.close();
  }
});
