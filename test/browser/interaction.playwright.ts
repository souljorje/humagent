import fs from 'node:fs';

import type { Locator } from '@playwright/test';

import type { OpenOnlyResult } from '../../src/protocol';
import { LIMITS } from '../../src/shared/limits';
import { ownerClient } from '../fixtures';
import { expect, feedbackComposer, markerFor, test, toggle } from './fixtures';

test.use({ deviceScaleFactor: 2 });

interface PageApi {
  submit(input: unknown): Promise<string>;
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Missing box');
  return rect;
}

async function saveComment(panel: Locator, text: string) {
  const field = panel.getByRole('textbox', { name: 'Comment' });
  await field.fill(text);
  await field.press('Enter');
  await expect(panel).toBeHidden();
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
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'keydown']) {
          window.addEventListener(type, (event) => {
            if (event.target.matches?.('a[href="#answers-title"]') ||
                event.target.closest?.('[data-humagent-inline]') ||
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
  const button = toggle(page);
  const hint = page.locator('.keyboard-hint');
  const composer = feedbackComposer(page);
  const drafts = composer.getByRole('listitem');
  const panel = page.getByRole('dialog', { name: /^(Edit )?Comment$/ });
  const field = panel.getByRole('textbox', { name: 'Comment' });
  const selectionCount = panel.locator('.selection-count');
  const idle = composer.getByText('No agent connected');
  const waiting = composer.getByText('Agent connected', { exact: true });
  const working = composer.getByText('Agent working');
  const boxes = page.locator('[data-humagent-ui] .selection-box');
  const markers = page.locator('[data-humagent-ui] .marker');
  const link = page.getByRole('link', { name: 'Go to the page form' });
  const submit = page.getByRole('button', { name: 'Submit from page code' });
  const result = page.locator('[data-submit-result]');

  // Browse mode lets the page act and submits from page code.
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(composer.getByRole('textbox')).toBeHidden();
  const collapsed = await box(composer);
  const control = await box(button);
  expect(collapsed.width).toBeLessThanOrEqual(control.width + 16);
  expect(collapsed.height).toBeLessThanOrEqual(control.height + 16);
  await button.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Give feedback');
  await button.focus();
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toHaveText('Give feedback');
  await expect(page.locator('.toggle-dot')).toHaveAttribute(
    'data-state',
    'idle',
  );
  await button.click();
  // A mouse press keeps the focus on the toggle, but not its tooltip.
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toBeHidden();
  await composer.locator('.tooltip-anchor:has(> .send)').hover();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toHaveText('Connect an agent to send your feedback');
  const version = (await client.view({})).version;
  const cancelWait = humagent.run('wait', source, '--no-open');
  try {
    await expect(waiting).toBeVisible();
    await expect(tooltip).toHaveText(
      'Select drafts or add an instruction to send.',
    );
  } finally {
    cancelWait.child.kill('SIGINT');
    await cancelWait.exit;
  }
  await expect(idle).toBeVisible();
  await expect(tooltip).toHaveText('Connect an agent to send your feedback');
  expect((await client.view({})).version).toBe(version);
  await button.click();

  await expect(page.locator('[data-copy]')).toHaveCount(3);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const copy = page.getByRole('button', { name: 'Copy /humagent ./page.html' });
  await copy.click();
  await expect(copy).toHaveAttribute('data-copied', '');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '/humagent ./page.html',
  );
  await expect(copy).not.toHaveAttribute('data-copied');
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
  await expect(page.locator('.toggle-count')).toHaveText('1');
  await expect(drafts).toHaveCount(0);
  await expect(markers).toHaveCount(0);
  const blankKeys = { '': 'Empty key', '  ': 'Space key' };
  const blankSubmission = await page.evaluate(
    (data) =>
      (window as unknown as { humagent: PageApi }).humagent.submit({ data }),
    blankKeys,
  );
  await expect(page.locator('.toggle-count')).toHaveText('2');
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
  await expect(page.locator('.toggle-count')).toHaveText('2');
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
  // An empty paragraph before the headline has no area, so arrow keys skip it.
  await page
    .locator('#headline')
    .evaluate((headline) => headline.before(document.createElement('p')));
  await page.keyboard.press('Alt+KeyS');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(idle).toBeVisible();
  await expect(composer.locator('.agent-hint code')).toHaveText('/humagent');
  await expect(drafts.first()).toContainText('Page submission');

  await page.keyboard.press('ArrowUp');
  await expect(hint).toHaveText(/^Element (\d+) of \1\./);
  await page.keyboard.press('Escape');
  await expect(hint).toBeHidden();
  await expect(boxes).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(hint).toHaveText(/^Element (\d+) of \1\./);
  await page.keyboard.press('ArrowDown');
  await expect(hint).toHaveText(/^Element 1 of /);
  const demoTitle = page.locator('#headline');
  await demoTitle.evaluate((original) => {
    const replacement = original.cloneNode(true) as HTMLElement;
    replacement.style.translate = '12px';
    original.replaceWith(replacement);
  });
  await expect
    .poll(async () => {
      const outline = await boxes.first().boundingBox();
      return outline && Math.abs(outline.x - (await box(demoTitle)).x);
    })
    .toBeLessThanOrEqual(1);
  await expect(hint).toHaveText(/^Element 1 of /);
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await field.press('Escape');
  await expect(panel).toBeHidden();

  await link.hover();
  await expect(boxes).toHaveCount(1);
  const linkBox = await box(link);
  const selectionBox = await box(boxes.first());
  expect(Math.abs(selectionBox.x - linkBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(selectionBox.width - linkBox.width)).toBeLessThanOrEqual(1);
  await button.hover();
  await expect(boxes).toHaveCount(0);

  await link.click();
  await expect(selectionCount).toBeHidden();
  await expect(field).toBeFocused();
  // An Enter that confirms IME composition neither saves nor closes the editor.
  await field.fill('漢字');
  for (const init of [{ isComposing: true }, { keyCode: 229 }])
    await field.evaluate(
      (element, init) =>
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            composed: true,
            cancelable: true,
            ...init,
          }),
        ),
      init,
    );
  await expect(panel).toBeVisible();
  await expect(field).toHaveValue('漢字');
  await field.fill('');
  await expect(page.locator('body')).not.toHaveAttribute('data-page-event');
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');
  expect(new URL(page.url()).hash).toBe('');
  const instruction = composer.getByRole('textbox', { name: 'Instruction' });
  await field.fill('Keep this out of the instruction field.');
  await instruction.click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Keep this out of the instruction field.');
  await expect(panel).toHaveClass(/shake/);
  await instruction.click();
  await expect(panel).toBeHidden();
  await expect(instruction).not.toBeFocused();
  await link.click();
  await field.fill('Keep this until the second press.');
  await submit.click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Keep this until the second press.');
  await expect(panel).toHaveClass(/shake/);
  await submit.click();
  await expect(panel).toBeHidden();
  await expect(result).toHaveText('Saved draft ' + submitted);
  await expect(drafts).toHaveCount(2);
  await page.locator('body').dispatchEvent('keydown', { key: 'Escape' });
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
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
  await button.click();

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
  await expect(selectionCount).toBeHidden();
  await expect(boxes.first()).toBeVisible();
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');
  await page.keyboard.press('Escape');

  const inline = page.getByRole('textbox', { name: 'Edit text', exact: true });
  // Separate presses on one element dismiss the clean Comment pill.
  await demoTitle.click({ position: { x: 24, y: 12 } });
  await expect(field).toBeFocused();
  await demoTitle.click({ position: { x: 94, y: 12 } });
  await expect(panel).toBeHidden();

  // Only a double-click on text opens the inline editor.
  const titleBox = await box(demoTitle);
  await demoTitle.dblclick({ position: { x: titleBox.width - 8, y: 12 } });
  await expect(field).toBeFocused();
  await expect(inline).toBeHidden();
  await field.press('Escape');
  await demoTitle.evaluate((node) => {
    node.style.minHeight = '300px';
    node.scrollIntoView({ block: 'start' });
  });
  await demoTitle.dblclick({ position: { x: 24, y: 12 } });
  await expect(inline).toBeFocused();
  const textPanel = page.getByRole('dialog', { name: 'Text edit' });
  expect((await box(textPanel)).y - (await box(demoTitle)).y).toBeLessThan(48);
  await inline.click({ position: { x: 24, y: 12 } });
  expect(
    await inline.evaluate((node) => {
      const selection = document.getSelection();
      return !!selection?.isCollapsed && node.contains(selection.anchorNode);
    }),
  ).toBe(true);
  await inline.press('Escape');
  await demoTitle.evaluate((node) => node.style.removeProperty('min-height'));
  await expect(inline).toBeHidden();
  await expect(boxes).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');

  // A single click opens Comment, even on editable source text.
  await page.locator('#headline').click();
  await expect(panel.getByRole('button', { name: 'Text edit' })).toBeHidden();
  await expect(field).toBeFocused();
  await link.click();
  expect(new URL(page.url()).hash).toBe('');
  await expect(panel).toBeHidden();
  await expect(page.locator('body')).not.toHaveAttribute('data-window-event');

  const headlineRange = page.locator('#headline');
  await headlineRange.scrollIntoViewIfNeeded();
  const range = await headlineRange.evaluate((node) => {
    const text = node.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 'Show'.length);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  });
  await page.mouse.move(range.left + 1, range.y);
  await page.mouse.down();
  await page.mouse.move(range.right - 1, range.y, { steps: 8 });
  await page.mouse.up();
  await expect(field).toBeFocused();
  await field.fill('One target.');
  await field.press('End');
  await field.press('Shift+Enter');
  await expect(field).toHaveValue('One target.\n');
  await field.press('Enter');
  await expect(panel).toBeHidden();
  await page.locator('#headline').scrollIntoViewIfNeeded();
  await expect(markers).toHaveCount(1);

  // Shift with a click adds and removes elements.
  const headline = page.locator('#mock-headline');
  const cta = page.locator('.mock-cta');
  const plan = page.locator('.mock-cards li:nth-child(1) b');
  const launch = page.locator('.mock-cards li:nth-child(3) span');
  await headline.click();
  await field.fill('Three targets.');
  await cta.click({ modifiers: ['Shift'] });
  await plan.click({ modifiers: ['Shift'] });
  await expect(selectionCount).toHaveText('3 selected');
  await cta.click({ modifiers: ['Shift'] });
  await expect(selectionCount).toHaveText('2 selected');
  await launch.dblclick({ modifiers: ['Shift'] });
  await expect(inline).toBeHidden();
  await expect(selectionCount).toHaveText('2 selected');
  await expect(boxes).toHaveCount(2);
  await launch.click({ modifiers: ['Shift'] });
  await expect(selectionCount).toHaveText('3 selected');
  await expect(boxes).toHaveCount(3);
  await expect(field).toHaveValue('Three targets.');
  await field.press('Enter');
  const marker = markerFor(page, 'Three targets.');
  await expect(marker).toBeVisible();
  const markerX = await marker.evaluate((node) =>
    Number.parseFloat(node.style.left),
  );
  const headlineBox = await box(headline);
  expect(markerX).toBeGreaterThanOrEqual(headlineBox.x);
  expect(markerX).toBeLessThanOrEqual(headlineBox.x + headlineBox.width);

  // Reopening a draft selects all its targets.
  await marker.click();
  await expect(boxes).toHaveCount(3);
  await expect(field).toHaveValue('Three targets.');
  await saveComment(panel, 'Three targets, edited.');
  await expect(marker).toHaveCount(0);
  const editedMarker = markerFor(page, 'Three targets, edited.');
  await expect(editedMarker).toBeFocused();
  await page.mouse.move(0, 0);
  await button.focus();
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
  await page
    .locator(`.marker[data-review-id=${JSON.stringify(reviewId)}]`)
    .click();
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
  await saveComment(panel, 'A note on the whole page.');
  await expect(drafts).toHaveCount(5);
  await expect(markers).toHaveCount(markerCount);

  const receive = await humagent.wait(source);
  await expect(waiting).toBeVisible();
  await composer.getByRole('button', { name: 'Comment on page' }).click();
  await field.fill('This review is still open.');
  await instruction.press('Control+Enter');
  await expect(composer.getByRole('alert')).toHaveText(
    'Save or cancel your review before sending.',
  );
  await expect(field).toHaveValue('This review is still open.');
  await field.press('Escape');
  await editedMarker.click();
  await expect(field).toHaveValue('Three targets, edited.');
  await composer
    .getByRole('textbox', { name: 'Instruction' })
    .press('Control+Enter');
  const delivery = await receive();
  await expect(working).toBeVisible();
  await expect(panel).toHaveAttribute('data-readonly', '');
  await expect(panel).toContainText('Three targets, edited.');
  await expect(field).toBeHidden();
  await expect(panel.getByRole('button', { name: 'Save' })).toBeHidden();
  await panel.getByRole('button', { name: 'Close' }).click();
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
  expect(byComment('One target.')?.targets[0].anchor?.quote).toBe('Show');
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
  await button.click();
  await humagent.stop();
  await expect(banner).toBeVisible();
  const socket = page.waitForEvent('websocket');
  await retry.click();
  await socket;
  const restarted = await humagent.run('demo', '--no-open').result<{
    session: string;
  }>();
  expect(restarted.session).toBe(opened.session);
  await expect(composer).toHaveAttribute('data-connection', 'connected', {
    timeout: 30000,
  });
  await expect(page.locator('.toggle-dot')).toHaveAttribute(
    'data-state',
    'sent',
  );
  await button.click();
  await expect(composer.getByText('Feedback sent')).toBeVisible();
  await expect(banner).toBeHidden();

  // End asks first and names the drafts that it discards.
  const ended = await humagent.wait(source, '--done', delivery.receipt);
  await page.locator('#headline').click();
  await saveComment(panel, 'A draft that End discards.');
  await expect(drafts).toHaveCount(1);
  const end = composer.getByRole('button', { name: 'End session' });
  const question = composer.getByRole('group', { name: 'End session' });
  await end.click();
  await expect(question).toContainText('End the session and discard 1 draft?');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();
  await expect(drafts).toHaveCount(1);
  await expect(waiting).toBeVisible();
  await end.click();
  await question.getByRole('button', { name: 'End session' }).click();
  expect(await ended()).toEqual({ status: 'ended', session: opened.session });
  await expect(composer.getByRole('alert')).toHaveText('Session ended.');
  await expect(end).toBeDisabled();
  await expect(retry).toBeHidden();
});
