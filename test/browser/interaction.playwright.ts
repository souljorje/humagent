import fs from 'node:fs';

import type { Locator } from '@playwright/test';

import type { OpenOnlyResult } from '../../src/protocol';
import { LIMITS } from '../../src/shared/limits';
import { ownerClient } from '../fixtures';
import { expect, test } from './fixtures';

test.use({ deviceScaleFactor: 2 });

interface PageApi {
  submit(input: unknown): Promise<string>;
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Missing box');
  return rect;
}

test('the demo browses, selects several elements, submits from page code, sends, and ends', async ({
  page,
  humagent,
}) => {
  test.setTimeout(90000);
  const opened = await humagent
    .run('demo', '--no-open')
    .result<OpenOnlyResult>();
  const source = opened.source.value;
  const { client } = ownerClient(opened);
  const html = fs.readFileSync(source, 'utf8');
  fs.writeFileSync(
    source,
    html.replace('<head>', '<head><script src="/observe-events.js"></script>'),
  );
  await page.route('**/observe-events.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'keydown']) {
          window.addEventListener(type, (event) => {
            if (event.target.matches?.('a[href="#answers-title"]') ||
                event.target.id === 'closest-form' ||
                event.key === 'Escape')
              document.body.dataset.windowEvent = type;
          }, true);
        }
      `,
    }),
  );
  await page.goto(opened.url);
  await humagent.ready();
  const toolbar = page.getByRole('toolbar', { name: 'Humagent tools' });
  const browse = toolbar.getByRole('button', { name: 'Browse' });
  const select = toolbar.getByRole('button', { name: 'Select' });
  const comment = toolbar.getByRole('button', { name: 'Comment', exact: true });
  const textEdit = toolbar.getByRole('button', { name: 'Text edit' });
  const hint = toolbar.getByRole('status');
  const composer = page.getByRole('region', { name: 'Feedback composer' });
  const drafts = composer.getByRole('listitem');
  const panel = page.getByRole('dialog', { name: 'Comment' });
  const field = panel.getByRole('textbox', { name: 'Comment' });
  const boxes = page.locator('[data-humagent-ui] .selection-box');
  const markers = page.locator('[data-humagent-ui] .marker');
  const link = page.getByRole('link', { name: 'Go to the page form' });
  const submit = page.getByRole('button', { name: 'Submit from page code' });
  const result = page.locator('[data-submit-result]');

  // Browse mode lets the page act and submits from page code.
  await expect(browse).toHaveAttribute('aria-pressed', 'true');
  await expect(select).toHaveAttribute('aria-pressed', 'false');
  await expect(hint).toBeHidden();
  await link.click();
  await expect.poll(() => new URL(page.url()).hash).toBe('#answers-title');
  await expect(page.locator('body')).toHaveAttribute(
    'data-window-event',
    'click',
  );
  await submit.click();
  await expect(result).toHaveText(/^Saved draft \S+$/);
  const submitted = (await result.textContent())!.replace('Saved draft ', '');
  await expect(boxes).toHaveCount(0);
  await expect(drafts).toHaveCount(1);
  await expect(drafts.first()).toContainText('Page submission');
  await expect(markers).toHaveCount(0);
  const blankKeys = { '': 'Empty key', '  ': 'Space key' };
  const blankSubmission = await page.evaluate(
    (data) =>
      (window as unknown as { humagent: PageApi }).humagent.submit({ data }),
    blankKeys,
  );
  await expect(drafts).toHaveCount(2);
  const refusals = await page.evaluate(async (limit) => {
    const api = (window as unknown as { humagent: PageApi }).humagent;
    const refusal = (input: unknown) =>
      api.submit(input).then(
        () => '',
        (error: Error) => error.message,
      );
    return [
      await refusal({ data: ['not', 'an', 'object'] }),
      await refusal({ data: {}, comment: 'x'.repeat(limit + 1) }),
    ];
  }, LIMITS.comment);
  expect(refusals[0]).toBe('The data must be a JSON object.');
  expect(refusals[1]).toContain(
    `Comment must be 0–${LIMITS.comment} characters`,
  );
  await expect(drafts).toHaveCount(2);
  await page.evaluate(() => {
    history.replaceState(null, '', location.pathname);
    delete document.body.dataset.windowEvent;
  });

  // Select mode takes clicks before the page.
  await link.evaluate((node) => {
    const record = (event: Event) => {
      document.body.dataset.pageEvent = event.type;
    };
    for (const type of [
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
    ])
      node.addEventListener(type, record);
    document.body.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') record(event);
    });
  });
  await page.keyboard.press('Alt+KeyS');
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await expect(browse).toHaveAttribute('aria-pressed', 'false');
  await expect(hint).toHaveText('Click an element');
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ ...viewport, width: 320 });
  const mode = await box(select);
  const tool = await box(comment);
  const center = ({ y, height }: { y: number; height: number }) =>
    y + height / 2;
  expect(center(mode)).toBe(center(await box(browse)));
  expect(tool.y).toBeGreaterThanOrEqual(mode.y + mode.height);
  for (const control of [
    textEdit,
    toolbar.getByRole('button', { name: 'Review brief' }),
    hint,
  ])
    expect(
      Math.abs(center(await box(control)) - center(tool)),
    ).toBeLessThanOrEqual(1);
  expect((await box(hint)).x).toBeGreaterThan((await box(textEdit)).x);
  await page.setViewportSize(viewport);
  await link.click();
  await expect(hint).toHaveText('1 selected');
  await expect(boxes).toHaveCount(1);
  await expect(page.locator('body')).not.toHaveAttribute('data-page-event');
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');
  expect(new URL(page.url()).hash).toBe('');
  const linkBox = await box(link);
  const selectionBox = await box(boxes.first());
  expect(Math.abs(selectionBox.x - linkBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(selectionBox.width - linkBox.width)).toBeLessThanOrEqual(1);
  await submit.click();
  await expect(boxes).toHaveCount(1);
  await expect(hint).toHaveText('1 selected');
  await expect(result).toHaveText('Saved draft ' + submitted);
  await expect(drafts).toHaveCount(2);
  await page.locator('body').dispatchEvent('keydown', { key: 'Escape' });
  await expect(boxes).toHaveCount(0);
  await expect(hint).toHaveText('Click an element');
  await expect(page.locator('body')).not.toHaveAttribute('data-page-event');
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');
  await page.locator('body').dispatchEvent('keydown', { key: 'Escape' });
  await expect(page.locator('body')).toHaveAttribute(
    'data-page-event',
    'keydown',
  );
  await expect(page.locator('body')).toHaveAttribute(
    'data-window-event',
    'keydown',
  );
  await page.evaluate(() => {
    delete document.body.dataset.windowEvent;
  });
  await link.click();
  await browse.click();
  await expect(boxes).toHaveCount(0);
  await expect(hint).toBeHidden();
  await select.click();
  await expect(select).toHaveAttribute('aria-pressed', 'true');

  const form = page.getByRole('form', { name: 'Launch questionnaire' });
  await form.scrollIntoViewIfNeeded();
  const formPoint = await form.evaluate((element: HTMLFormElement) => {
    element.id = 'closest-form';
    element.style.padding = '24px';
    const control = document.createElement('input');
    control.type = 'hidden';
    control.name = 'closest';
    element.append(control);
    if (typeof element.closest === 'function')
      throw new Error('The named control did not shadow closest.');
    const { left, top } = element.getBoundingClientRect();
    const point = { x: left + 8, y: top + 8 };
    if (document.elementFromPoint(point.x, point.y) !== element)
      throw new Error('The pointer must land on the form itself.');
    return point;
  });
  await page.mouse.click(formPoint.x, formPoint.y);
  await expect(hint).toHaveText('1 selected');
  await expect(boxes.first()).toBeVisible();
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');
  await page.keyboard.press('Escape');

  // The double-click trigger works in Select mode.
  await page.locator('#headline').dblclick({ position: { x: 24, y: 12 } });
  const inline = page.getByRole('textbox', { name: 'Edit text', exact: true });
  await expect(inline).toBeFocused();
  await inline.press('Escape');
  await expect(inline).toBeHidden();
  await expect(boxes).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');

  // Select first: one element, then Comment.
  await page.locator('#headline').click();
  await expect(textEdit).toBeDisabled();
  await comment.click();
  await expect(field).toBeFocused();
  await link.click();
  expect(new URL(page.url()).hash).toBe('');
  await expect(boxes).toHaveCount(1);
  await expect(page.locator('body')).toHaveAttribute(
    'data-page-event',
    'keydown',
  );
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');
  await field.press('Escape');
  await expect(panel).toBeHidden();
  await expect(boxes).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');

  await page.locator('#headline').click();
  await comment.click();
  await field.fill('One target.');
  await field.press('Enter');
  await expect(panel).toBeHidden();
  await expect(boxes).toHaveCount(0);
  await page.locator('#headline').scrollIntoViewIfNeeded();
  await expect(markers).toHaveCount(1);
  await expect(textEdit).toBeEnabled();

  // Shift with a click adds and removes elements.
  const headline = page.locator('#mock-headline');
  const cta = page.locator('.mock-cta');
  const plan = page.locator('.mock-cards li:nth-child(1) b');
  const launch = page.locator('.mock-cards li:nth-child(3) span');
  await headline.click();
  await cta.click({ modifiers: ['Shift'] });
  await plan.click({ modifiers: ['Shift'] });
  await expect(hint).toHaveText('3 selected');
  await cta.click({ modifiers: ['Shift'] });
  await expect(hint).toHaveText('2 selected');
  await expect(textEdit).toBeDisabled();
  await launch.dblclick({ modifiers: ['Shift'] });
  await expect(inline).toBeHidden();
  await expect(hint).toHaveText('2 selected');
  await expect(boxes).toHaveCount(2);
  await launch.click({ modifiers: ['Shift'] });
  await expect(hint).toHaveText('3 selected');
  await expect(boxes).toHaveCount(3);
  await comment.click();
  await field.fill('Three targets.');
  await field.press('Enter');
  await expect(panel).toBeHidden();
  const marker = page.getByRole('button', { name: /Draft .*Three targets/ });
  await expect(marker).toBeVisible();
  const markerX = await marker.evaluate((node) =>
    Number.parseFloat(node.style.left),
  );
  const headlineBox = await box(headline);
  expect(markerX).toBeGreaterThanOrEqual(headlineBox.x);
  expect(markerX).toBeLessThanOrEqual(headlineBox.x + headlineBox.width);

  // Reopening a draft selects all its targets.
  await marker.click();
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(boxes).toHaveCount(3);
  await expect(field).toHaveValue('Three targets.');
  await field.fill('Three targets, edited.');
  await field.press('Enter');
  await expect(panel).toBeHidden();
  await expect(boxes).toHaveCount(0);
  await expect(composer).toContainText('Three targets, edited.');

  // The current file position cannot resolve an ambiguous target from an older revision.
  const { pending } = (await client.view({})).session;
  const { context } = pending.find((draft) => draft.id === submitted)!;
  await page.evaluate(() => {
    const group = document.createElement('div');
    group.id = 'revision-targets';
    group.style.cssText = 'position: fixed; top: 80px; left: 30px';
    group.innerHTML = '<p>Same text</p><p>Different text</p><p>Other text</p>';
    document.body.append(group);
  });
  const { reviewId } = await client.saveDraft({
    review: {
      tool: 'comment',
      context: { ...context, revision: 'earlier-revision' },
      targets: [
        { selector: '#revision-targets > p:nth-child(odd)', text: 'Same text' },
      ],
      changes: [],
      summary: { title: 'Earlier draft', items: [], comment: 'Earlier draft' },
    },
  });
  await page.getByRole('button', { name: /Draft .*Earlier draft/ }).click();
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await field.fill('Pending edit');
  await expect(boxes.first()).toBeVisible();
  await page.locator('#revision-targets > p:nth-child(2)').evaluate((node) => {
    node.textContent = 'Same text';
  });
  await expect(boxes.first()).toBeHidden();
  await field.press('Enter');
  await expect(panel.getByRole('alert')).toHaveText(
    'Target unavailable. Cancel this edit and inspect the page.',
  );
  await expect(field).toHaveValue('Pending edit');
  expect(
    (await client.view({})).session.pending.find(({ id }) => id === reviewId)
      ?.summary.comment,
  ).toBe('Earlier draft');
  await field.press('Escape');
  await client.removeDraft({ id: reviewId });

  // A general comment has no target and no marker.
  const markerCount = await markers.count();
  await composer.getByRole('button', { name: 'Comment on page' }).click();
  await expect(field).toBeFocused();
  await field.fill('A note on the whole page.');
  await field.press('Enter');
  await expect(panel).toBeHidden();
  await expect(drafts).toHaveCount(5);
  await expect(markers).toHaveCount(markerCount);

  const receive = await humagent.wait(source);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  const delivery = await receive();
  if (!('receipt' in delivery)) throw new Error('Missing receipt');
  const reviews = delivery.feedback.flatMap((feedback) => feedback.reviews);
  expect(reviews).toHaveLength(5);
  for (const review of reviews)
    expect(review.context.viewport?.pixelRatio).toBe(2);
  const byComment = (text: string) =>
    reviews.find((review) => review.summary.comment === text);
  expect(byComment('One target.')?.targets.map(({ id }) => id)).toEqual([
    'headline',
  ]);
  expect(
    byComment('Three targets, edited.')?.targets.map(({ text }) => text),
  ).toEqual([
    'Ship your next idea faster.',
    'Plan',
    'Release notes in one click.',
  ]);
  expect(byComment('A note on the whole page.')).toMatchObject({
    tool: 'comment',
    targets: [],
  });
  expect(reviews.find(({ id }) => id === submitted)).toMatchObject({
    tool: 'form',
    targets: [],
    data: { plan: 'pilot-first', channels: ['email', 'web'] },
    summary: {
      title: 'Page submission',
      items: [
        { label: 'plan', value: 'pilot-first' },
        { label: 'channels', value: ['email', 'web'] },
      ],
      comment: 'Revise the launch plan. Do not execute it.',
    },
  });
  const blankReview = reviews.find(({ id }) => id === blankSubmission);
  expect(blankReview?.data).toEqual(blankKeys);
  expect(blankReview?.summary.items).toEqual([
    { label: 'Field', value: 'Empty key' },
    { label: 'Field', value: 'Space key' },
  ]);

  // A stopped server shows the banner. Retry opens a socket at once.
  const banner = composer.getByText('Connection lost. Reconnecting…');
  const retry = composer.getByRole('button', { name: 'Retry' });
  await humagent.stop();
  await expect(banner).toBeVisible();
  const socket = page.waitForEvent('websocket');
  await retry.click();
  await socket;
  const restarted = await humagent.run('demo', '--no-open').result<{
    session: string;
  }>();
  expect(restarted.session).toBe(opened.session);
  await expect(page.getByText('Connected', { exact: true })).toBeVisible({
    timeout: 30000,
  });
  await expect(banner).toBeHidden();

  // End asks first and names the drafts that it discards.
  const ended = await humagent.wait(source, '--done', delivery.receipt);
  await page.locator('#headline').click();
  await comment.click();
  await field.fill('A draft that End discards.');
  await field.press('Enter');
  await expect(drafts).toHaveCount(1);
  const end = composer.getByRole('button', { name: 'End session' });
  const question = composer.getByRole('group', { name: 'End session' });
  await end.click();
  await expect(question).toContainText('End the session and discard 1 draft?');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();
  await expect(drafts).toHaveCount(1);
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await end.click();
  await question.getByRole('button', { name: 'End session' }).click();
  expect(await ended()).toEqual({ status: 'ended', session: opened.session });
  await expect(composer.getByRole('alert')).toHaveText('Session ended.');
  await expect(end).toBeDisabled();
  await expect(retry).toBeHidden();
});
