import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import {
  type Input,
  OPEN_PATH,
  RPC_PATH,
  type WaitResult,
} from '../../src/protocol';
import type { Session } from '../../src/session';
import { LIMITS } from '../../src/shared/limits';
import { legacyFile, ownerClient } from '../fixtures';
import { expect, markerFor, openComposer, test, toggle } from './fixtures';

const panel = (page: Page) =>
  page.getByRole('dialog', { name: /^(Edit )?Comment$/ });
const field = (page: Page) =>
  panel(page).getByRole('textbox', { name: 'Comment' });
const composer = (page: Page) =>
  page.getByRole('region', { name: 'Feedback composer' });
const markers = (page: Page) => page.locator('[data-humagent-ui] .marker');

async function comment(page: Page, selector: string, value: string) {
  await openComposer(page);
  await page.locator(selector).click();
  await expect(field(page)).toBeFocused();
  await field(page).fill(value);
}

test('the built demo restores drafts, delivers a comment, and clears its marker on receipt completion', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.demo();
  await openComposer(page);
  const source = opened.source.value;
  const join = new URL(opened.url);
  const current = new URL(page.url());
  expect(join.pathname).toBe(OPEN_PATH);
  expect(join.hash.length).toBeGreaterThan(1);
  expect(current.origin).toBe(join.origin);
  expect(current.pathname).toBe('/index.html');
  expect(current.hash + current.search).toBe('');
  expect(page.frames()).toHaveLength(1);

  const first = 'Make the headline shorter.';
  const next = 'Keep the new headline direct.';
  await comment(page, '#headline', first);
  await panel(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(markers(page)).toHaveCount(1);
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(composer(page)).toContainText(first);
  await expect(markers(page)).toHaveCount(1);
  const tooltip = page.getByRole('tooltip');
  await markers(page).hover();
  await expect(tooltip).toHaveText('Review 1: Comment');
  await page.mouse.move(0, 0);
  await expect(tooltip).toBeHidden();
  // A key press makes the next focus a keyboard focus, which shows the tooltip.
  await page.keyboard.press('Shift');
  await markers(page).focus();
  await expect(tooltip).toHaveText('Review 1: Comment');
  await markers(page).click();
  await expect(field(page)).toHaveValue(first);
  await field(page).press('Escape');

  const instruction = composer(page).getByRole('textbox', {
    name: 'Instruction',
  });
  await instruction.fill('Keep the tone friendly.');
  const receive = await humagent.wait(source);
  await expect(
    composer(page).getByText('Agent connected', { exact: true }),
  ).toBeVisible();
  const reviewId = await markers(page).getAttribute('data-review-id');
  const request = page.waitForRequest(
    (outgoing) => new URL(outgoing.url()).pathname === `${RPC_PATH}/send`,
  );
  const marker = markers(page);
  await marker.focus();
  await expect(marker).toBeFocused();
  await expect(tooltip).toHaveText('Review 1: Comment');
  await composer(page)
    .getByRole('button', { name: 'Send', exact: true })
    .evaluate((button) => (button as HTMLButtonElement).click());
  const sent = (await request).postDataJSON() as Input<'send'>;
  expect(sent.checked).toEqual([reviewId]);
  expect(sent.resolution).toEqual({
    page: source,
    revision: sent.revision,
    reviews: {
      [reviewId!]: {
        draftVersion: 1,
        revision: sent.revision,
        unresolved: [],
      },
    },
  });
  const delivery = await receive();
  expect(delivery).toMatchObject({
    status: 'feedback',
    session: opened.session,
    source: opened.source,
    feedback: [
      {
        instruction: 'Keep the tone friendly.',
        reviews: [
          {
            tool: 'comment',
            summary: { comment: first },
            targets: [
              {
                id: 'headline',
                selector: 'h1#headline',
                text: 'Show your agent what you mean',
                point: { x: expect.any(Number), y: expect.any(Number) },
              },
            ],
          },
        ],
      },
    ],
  });
  if (!('receipt' in delivery)) throw new Error('Missing receipt');
  await expect(marker).toHaveAttribute('data-sent', 'true');
  await expect(marker).toBeFocused();
  await expect(tooltip).toHaveText('Review 1: Comment');
  await expect(composer(page).getByRole('listitem')).toHaveCount(0);
  const interrupted = await humagent.wait(source, '--done', delivery.receipt);
  await expect(markers(page)).toHaveCount(0);

  await comment(page, '#headline', next);
  await field(page).press('Enter');
  await expect(markers(page)).toHaveCount(1);
  await expect(composer(page)).toContainText(next);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    `**${RPC_PATH}/setInstruction`,
    async (route) => {
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await instruction.fill('An earlier instruction.');
  await held.promise;
  try {
    await instruction.fill('Preserve the copy.');
    expect(
      await page.evaluate(() =>
        window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
      ),
    ).toBe(false);
  } finally {
    release.resolve();
  }
  await expect(instruction).toHaveValue('Preserve the copy.');
  await expect(composer(page).getByText('Saved.', { exact: true })).toHaveText(
    'Saved.',
  );
  // Text that IME composition has not committed yet also keeps the page.
  const leaves = () =>
    page.evaluate(() =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    );
  expect(await leaves()).toBe(true);
  await instruction.dispatchEvent('compositionstart');
  expect(await leaves()).toBe(false);
  await instruction.dispatchEvent('compositionend');
  await expect.poll(leaves).toBe(true);

  const html = fs.readFileSync(source, 'utf8');
  fs.writeFileSync(
    source,
    html.replace('Give feedback on an existing page', 'Try another element'),
  );
  await humagent.stop();
  expect(await interrupted()).toEqual({
    status: 'interrupted',
    session: opened.session,
  });
  const resumed = await humagent.demo();
  await openComposer(page);
  expect(resumed.session).toBe(opened.session);
  expect(resumed.source.value).toBe(source);
  await expect(
    page.getByRole('heading', { name: 'Try another element' }),
  ).toBeVisible();
  await expect(markers(page)).toHaveCount(1);
  await expect(composer(page)).toContainText(next);
  await expect(instruction).toHaveValue('Preserve the copy.');
});

test('the composer sends large drafts and clears their markers after an ended receipt completes', async ({
  page,
  humagent,
}) => {
  const { source, session } = await humagent.demo();
  fs.writeFileSync(
    source.value,
    fs
      .readFileSync(source.value, 'utf8')
      .replace('</h1>', `<span hidden>${'x'.repeat(4000)}</span></h1>`),
  );
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  const draftRequest = page.waitForRequest(`**${RPC_PATH}/saveDraft`);
  await comment(page, '#headline', 'A comment on a long target.');
  await field(page).press('Enter');
  const draft = (await draftRequest).postDataJSON() as Input<'saveDraft'>;
  expect(draft.review.targets[0]?.text).toHaveLength(4000);
  await expect(markers(page)).toHaveCount(1);
  const { dataDirectory } = await humagent
    .run('status')
    .result<{ dataDirectory: string }>();
  await humagent.stop();
  const file = path.join(dataDirectory, 'sessions', `${session}.json`);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    format: number;
    session: Session;
  };
  const [saved] = stored.session.reviews;
  const target = {
    ...saved.targets[0],
    selector: saved.targets[0].selector!.padEnd(LIMITS.text),
  };
  // Seed at the draft limit without transferring the growing snapshot for each save.
  const reviews = Array.from({ length: LIMITS.pending }, () => ({
    ...saved,
    id: randomUUID(),
    targets: [target],
  }));
  fs.writeFileSync(
    file,
    JSON.stringify({
      ...stored,
      session: {
        ...stored.session,
        pagePath: '/index.html',
        source: { ...stored.session.source, root: path.dirname(source.value) },
        reviews: reviews.map((review) => ({
          ...review,
          targets: [{ ...target, elementKey: 'old-handle', uniqueText: true }],
        })),
      },
    }),
  );
  await humagent.demo();
  await openComposer(page);
  await expect(markers(page)).toHaveCount(LIMITS.pending);

  const receive = await humagent.wait(source.value);
  const sendRequest = page.waitForRequest(`**${RPC_PATH}/send`);
  await composer(page)
    .getByRole('button', { name: 'Send', exact: true })
    .click();
  const request = await sendRequest;
  expect(request.postDataBuffer()!.length).toBeLessThan(256 * 1024);
  const { page: sourcePage, revision } = saved.context;
  expect(request.postDataJSON()).toEqual({
    revision,
    checked: reviews.map(({ id }) => id),
    resolution: {
      page: sourcePage,
      revision,
      reviews: Object.fromEntries(
        reviews.map(({ id, draftVersion }) => [
          id,
          { draftVersion, revision, unresolved: [] },
        ]),
      ),
    },
  });
  const delivery = await receive();
  if (!('receipt' in delivery)) throw new Error('Missing receipt');
  expect(
    delivery.feedback[0].reviews.map(({ id, targets }) => ({ id, targets })),
  ).toEqual(reviews.map(({ id, targets }) => ({ id, targets })));
  const normalized = JSON.parse(fs.readFileSync(file, 'utf8')) as typeof stored;
  expect(normalized.session).not.toHaveProperty('pagePath');
  expect(normalized.session.source).not.toHaveProperty('root');
  expect(normalized.session.reviews[0].targets).toEqual([target]);
  await humagent.run('end', session).result();
  await expect(composer(page).getByRole('alert')).toHaveText('Session ended.');
  await expect(
    composer(page).getByRole('button', { name: 'Send', exact: true }),
  ).toBeDisabled();
  await expect(markers(page)).toHaveCount(LIMITS.pending);

  const done = await humagent
    .run('wait', source.value, '--done', delivery.receipt, '--no-open')
    .result<WaitResult>();
  expect(done).toEqual({ status: 'ended', session });
  await expect(markers(page)).toHaveCount(0);
  await expect(composer(page)).toHaveAttribute('data-connection', 'stopped');
});

test('Send stays under the RPC body limit with many unresolved targets', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.demo();
  await openComposer(page);
  const owner = ownerClient(opened).client;
  const draftRequest = page.waitForRequest(`**${RPC_PATH}/saveDraft`);
  await comment(page, '#headline', 'A draft with a resolved target.');
  await field(page).press('Enter');
  const { review } = (await draftRequest).postDataJSON() as Input<'saveDraft'>;
  await expect(markers(page)).toHaveCount(1);
  const draftId = await markers(page).getAttribute('data-review-id');
  const unresolved = Array.from({ length: 20_000 }, () => ({}));
  const largeReview = {
    ...review,
    targets: [...review.targets, ...unresolved],
    summary: { ...review.summary, comment: 'A draft with missing targets.' },
  };
  const missingIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const { reviewId } = await owner.saveDraft({ review: largeReview });
    missingIds.push(reviewId);
  }
  await expect(
    composer(page)
      .getByText('Not found on this page', { exact: true })
      .filter({ visible: true }),
  ).toHaveCount(3);

  const receive = await humagent.wait(opened.source.value);
  const sendRequest = page.waitForRequest(`**${RPC_PATH}/send`);
  await composer(page)
    .getByRole('button', { name: 'Send', exact: true })
    .click();
  const request = await sendRequest;
  expect(request.postDataBuffer()!.length).toBeLessThan(256 * 1024);
  const sent = request.postDataJSON() as Input<'send'>;
  const { revision } = review.context;
  expect(sent.resolution).toEqual({
    page: opened.source.value,
    revision,
    reviews: {
      [draftId!]: { draftVersion: 1, revision, unresolved: [] },
      ...Object.fromEntries(
        missingIds.map((id) => [
          id,
          {
            draftVersion: 1,
            revision,
            partial: true,
            unresolved: Array.from({ length: 16 }, (_, index) => index + 1),
          },
        ]),
      ),
    },
  });
  const delivery = await receive();
  if (!('receipt' in delivery)) throw new Error('Missing receipt');
  expect(delivery.feedback[0].reviews).toMatchObject([{ id: draftId }]);
  const { session } = await owner.view({});
  expect(session.pending.map(({ id }) => id)).toEqual(missingIds);
});

test('tools work under source styles and events, and markers follow locator evidence', async ({
  page,
  humagent,
}) => {
  const { source } = await humagent.demo();
  const before = await toggle(page).boundingBox();
  // Use a same-origin stylesheet so the interference runs under the demo's CSP.
  await page.route('**/interference.css', (route) =>
    route.fulfill({
      contentType: 'text/css',
      body: `
        html { transform: translateX(150px); }
        body { transform: translateX(25px); }
        [data-humagent-ui] { --ha-unit: 100px !important; }
        [data-humagent-ui], [data-humagent-ui] *,
        button, textarea, section, .marker {
          display: none !important;
          position: static !important;
          transform: translate(-9999px, -9999px) !important;
        }
        main section { display: block !important; position: relative !important; transform: none !important; }
      `,
    }),
  );
  await page.addStyleTag({ url: '/interference.css' });
  await page.evaluate(() => {
    const host = document.querySelector('[data-humagent-ui]')!;
    const stop = (event: Event) => event.stopImmediatePropagation();
    for (const type of ['click', 'input', 'keydown']) {
      document.body.addEventListener(type, stop, true);
      host.addEventListener(type, stop, true);
    }
  });
  expect(await toggle(page).boundingBox()).toEqual(before);

  const stalled = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route(`**${RPC_PATH}/saveDraft`, async (route) => {
    if (++attempts !== 1) {
      await route.continue();
      return;
    }
    await stalled.promise;
    await route.abort().catch(() => {});
  });
  const original = 'Write a shorter headline.';
  await comment(page, '#headline', original);
  const save = panel(page).getByRole('button', { name: 'Save', exact: true });
  await save.click();
  try {
    await expect(save).toBeDisabled();
    await field(page).press('Enter');
    await expect(panel(page).getByRole('alert')).toHaveText(
      'Another write is in progress.',
    );
    await expect(panel(page).getByRole('alert')).toHaveText(
      'The request timed out.',
      { timeout: 15000 },
    );
  } finally {
    stalled.resolve();
  }
  await humagent.ready();
  await openComposer(page);
  await expect(field(page)).toHaveValue(original);
  expect(attempts).toBe(1);
  await expect(markers(page)).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(panel(page)).toBeHidden();
  await expect(markers(page)).toHaveCount(1);
  expect(attempts).toBe(2);

  await page
    .locator('#headline')
    .evaluate((headline) => headline.after(headline.cloneNode(true)));
  await expect(markers(page)).toHaveCount(0);
  await expect(composer(page)).toContainText('Not found on this page');
  await page
    .locator('h1#headline')
    .last()
    .evaluate((headline) => headline.remove());
  await expect(markers(page)).toHaveCount(1);

  await page.locator('#headline').evaluate((headline) => {
    headline.textContent = 'A different headline';
  });
  await expect(markers(page)).toHaveCount(0);
  await expect(
    composer(page).getByRole('button', { name: 'Send', exact: true }),
  ).toBeDisabled();
  await page.locator('#headline').evaluate((headline) => {
    headline.textContent = 'Show  your agent  what you mean';
  });
  await expect(markers(page)).toHaveCount(1);

  const headlines = page.locator('h1#headline');
  await headlines.evaluate((headline) =>
    headline.after(headline.cloneNode(true)),
  );
  await expect(markers(page)).toHaveCount(0);
  await headlines.first().evaluate((headline) => headline.remove());
  await expect(headlines).toHaveCount(1);
  await expect(markers(page)).toHaveCount(1);
  await draftRow(page, original)
    .getByRole('button', { name: /Delete review/ })
    .click();
  await expect(markers(page)).toHaveCount(0);

  await page.locator('main').evaluate((main) => {
    const element = document.createElement('aside');
    element.textContent = 'An element with no ID';
    main.prepend(element);
  });
  await comment(page, 'main > aside', 'Selector-only comment.');
  await field(page).press('Enter');
  await expect(markers(page)).toHaveCount(1);
  await page
    .locator('main > aside')
    .evaluate((element) => element.after(element.cloneNode(true)));
  await expect(markers(page)).toHaveCount(1);
  await page.locator('main > aside').evaluateAll((elements) => {
    for (const element of elements) element.remove();
  });
  await expect(markers(page)).toHaveCount(0);
  await expect(draftRow(page, 'Selector-only comment.')).toContainText(
    'Not found on this page',
  );

  await page.locator('main').evaluate((main) => {
    const container = document.createElement('article');
    const first = document.createElement('p');
    first.textContent = 'Identical paragraph';
    container.append(first, first.cloneNode(true));
    main.prepend(container);
  });
  const twins = page.locator('main > article > p');
  await comment(
    page,
    'main > article > p:first-child',
    'On the first paragraph.',
  );
  await field(page).press('Enter');
  await expect(markers(page)).toHaveCount(1);
  await twins.first().evaluate((paragraph) => paragraph.remove());
  await expect(twins).toHaveCount(1);
  await expect(markers(page)).toHaveCount(1);
  await expect(
    draftRow(page, 'On the first paragraph.').getByRole('checkbox'),
  ).toBeChecked();

  const html = fs.readFileSync(source.value, 'utf8');
  fs.writeFileSync(
    source.value,
    html.replace(
      /<main\b[^>]*>/,
      '$&<article id="equal-buttons"><button>Delete</button><button>Delete</button><button>Delete</button></article><article id="paragraphs"><p>First paragraph</p><p>Second paragraph</p></article>' +
        '<p>Before<img id="covered-image" width="12" height="12" alt="">After</p>',
    ),
  );
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(markers(page)).toHaveCount(0);
  const secondButton = '#equal-buttons > button:nth-of-type(2)';
  await comment(page, secondButton, 'Second equal button.');
  await field(page).press('Enter');
  await expect(panel(page)).toBeHidden();
  await openComposer(page);
  await page.locator('#paragraphs > p:first-child').evaluate((paragraph) => {
    const range = document.createRange();
    range.setStart(paragraph.firstChild!, 0);
    range.setEnd(paragraph.nextElementSibling!.firstChild!, 6);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    paragraph.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(composer(page).getByRole('alert')).toHaveText(
    'Selected text is unavailable in the source.',
  );
  await expect(panel(page)).toBeHidden();
  await expect(composer(page).getByRole('listitem')).toHaveCount(3);

  await page.locator('#paragraphs > p:first-child').evaluate((paragraph) => {
    const text = paragraph.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, text.length);
    range.setEnd(paragraph.nextElementSibling!.firstChild!, 6);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    paragraph.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(field(page)).toBeFocused();
  await field(page).fill('A distinct paragraph.');
  await field(page).press('Enter');
  await expect(markers(page)).toHaveCount(2);

  await openComposer(page);
  await page.locator('#covered-image').evaluate((image) => {
    const range = document.createRange();
    range.setStart(image.previousSibling!, 2);
    range.setEnd(image.nextSibling!, 2);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    image.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(composer(page).getByRole('alert')).toHaveText(
    'Selected text is unavailable in the source.',
  );
  await expect(panel(page)).toBeHidden();
  await expect(composer(page).getByRole('listitem')).toHaveCount(4);

  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(markers(page)).toHaveCount(2);
  await expect(
    draftRow(page, 'Second equal button.').getByRole('checkbox'),
  ).toBeChecked();
  const buttonBox = (await page.locator(secondButton).boundingBox())!;
  const markerX = await markerFor(page, 'Second equal button').evaluate(
    (marker) => Number.parseFloat(marker.style.left),
  );
  expect(markerX).toBeGreaterThan(buttonBox.x);
  expect(markerX).toBeLessThan(buttonBox.x + buttonBox.width);
  const distinctMarker = markerFor(page, 'A distinct paragraph');
  const previousX = await distinctMarker.evaluate((marker) =>
    Number.parseFloat(marker.style.left),
  );
  await page.locator('#paragraphs > p:first-child').evaluate((paragraph) => {
    const replacement = paragraph.cloneNode(true) as HTMLElement;
    replacement.style.marginLeft = '24px';
    paragraph.replaceWith(replacement);
  });
  await expect(distinctMarker).toHaveCSS('left', previousX + 24 + 'px');
  await expect(markers(page)).toHaveCount(2);
  await expect(
    draftRow(page, 'A distinct paragraph.').getByRole('checkbox'),
  ).toBeChecked();

  fs.appendFileSync(source.value, '<!-- New source revision -->');
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(markers(page)).toHaveCount(2);
  await expect(
    draftRow(page, 'Second equal button.').getByRole('checkbox'),
  ).toBeChecked();
  await expect(markerFor(page, 'Second equal button')).toHaveCSS(
    'left',
    markerX + 'px',
  );
});

const inline = (page: Page) =>
  page.getByRole('textbox', { name: 'Edit text', exact: true });
const draftRow = (page: Page, text: string) =>
  composer(page)
    .getByRole('listitem')
    .filter({ hasText: text })
    .or(
      composer(page)
        .getByRole('listitem')
        .filter({
          has: page.locator(
            '.text-diff[aria-label*=' + JSON.stringify(text) + ']',
          ),
        }),
    );

async function selectWord(page: Page, word: string, last = false) {
  await openComposer(page);
  await page.locator('#headline').evaluate(
    (element, { word, last }) => {
      const node = element.firstChild!;
      const at = last
        ? node.textContent!.lastIndexOf(word)
        : node.textContent!.indexOf(word);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    },
    { word, last },
  );
}

async function textEdit(
  page: Page,
  selector: string,
  value: string,
  enter = false,
) {
  await page
    .locator(selector)
    .dblclick({ position: { x: enter ? 160 : 24, y: 12 } });
  await expect(inline(page)).toBeFocused();
  await inline(page).fill(value);
  if (enter) await inline(page).press('Enter');
  else
    await page
      .getByRole('dialog', { name: /^(Edit )?Text edit$/ })
      .getByRole('button', { name: 'Save', exact: true })
      .click();
  await expect(inline(page)).toBeHidden();
}

test('the built demo previews text, preserves checked drafts across source changes, and delivers confirmed misses', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.demo();
  await openComposer(page);
  const source = opened.source.value;
  const html = fs
    .readFileSync(source, 'utf8')
    .replace(
      '</h1>',
      '</h1><article id="edits"><p>Stable copy</p></article><article id="removed"><p>Deleted copy</p></article>',
    );
  fs.writeFileSync(source, html);
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  const tooltip = page.getByRole('tooltip');
  await page.locator('#existing-title').click();
  const commentIcon = panel(page).getByRole('button', {
    name: 'Comment',
    exact: true,
  });
  // The demo shows only the built-in tools.
  await expect(commentIcon).toBeVisible();
  await expect(
    panel(page).getByRole('button', { name: 'Review brief' }),
  ).toHaveCount(0);
  await expect(
    panel(page).getByRole('button', { name: /^(Edit )?Text edit$/ }),
  ).toBeHidden();
  await commentIcon.hover();
  await expect(tooltip).toHaveText('Comment');
  await page.locator('#headline').hover();
  await expect(tooltip).toBeHidden();
  await field(page).fill('Keep these controls discoverable.');
  await field(page).press('Enter');
  await expect(markers(page)).toHaveCount(1);

  const before = 'Show your agent what you mean';
  const first = 'Give the agent feedback in place';
  const headline = page.locator('#headline');
  await headline.dblclick({ position: { x: 24, y: 12 } });
  await expect(inline(page)).toBeFocused();
  await page.keyboard.type('A temporary headline');
  await expect(headline).toHaveText('A temporary headline');
  await inline(page).press('Escape');
  await expect(headline).toHaveText(before);

  await headline.dblclick({ position: { x: 24, y: 12 } });
  const editPanel = page.getByRole('dialog', { name: /^(Edit )?Text edit$/ });
  const editSave = editPanel.getByRole('button', { name: 'Save', exact: true });
  const editCancel = editPanel.getByRole('button', { name: 'Cancel' });
  const saveAnchor = editSave.locator('xpath=..');
  await expect(editSave).toBeDisabled();
  await page.keyboard.press('Shift');
  await saveAnchor.focus();
  await expect(saveAnchor).toBeFocused();
  await expect(tooltip).toHaveText('Save');
  await inline(page).fill('A stale edit');
  await editSave.focus();
  await expect(editSave).toBeFocused();
  await headline.evaluate((element, original) => {
    const replacement = element.cloneNode(false);
    replacement.textContent = original;
    element.replaceWith(replacement);
  }, before);
  await editSave.click();
  await expect(editPanel.getByRole('alert')).toContainText(
    'Target unavailable',
  );
  await expect(markers(page)).toHaveCount(1);
  await expect(draftRow(page, 'A stale edit')).toHaveCount(0);
  await editCancel.click();

  const editComment = 'Lead with the benefit.';
  await headline.dblclick({ position: { x: 24, y: 12 } });
  const editNote = editPanel.getByRole('textbox', { name: 'Review comment' });
  await editNote.fill(editComment);
  await expect(editSave).toBeDisabled();
  await inline(page).fill(first);
  const draftRequest = page.waitForRequest(`**${RPC_PATH}/saveDraft`);
  await editSave.click();
  await expect(inline(page)).toBeHidden();
  const { review } = (await draftRequest).postDataJSON() as Input<'saveDraft'>;
  expect(review.targets).toEqual([
    {
      id: 'headline',
      selector: 'h1#headline',
      text: before,
      anchor: {
        start: 0,
        end: before.length,
        quote: before,
        prefix: '',
        suffix: '',
      },
      point: { x: expect.any(Number), y: expect.any(Number) },
    },
  ]);
  const firstRow = draftRow(page, editComment);
  await expect(firstRow.locator('.text-diff del')).not.toHaveCount(0);
  await expect(firstRow.locator('.text-diff ins')).not.toHaveCount(0);
  await expect(firstRow).toContainText(editComment);
  await expect(firstRow.getByRole('checkbox')).toBeChecked();
  await expect(markers(page)).toHaveCount(2);
  await expect(markers(page).last()).toHaveAttribute(
    'aria-label',
    'Review 2: Text edit',
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(
          (range) => range.startContainer.textContent,
        ),
      ),
    )
    .toContain(first);
  // The text shows its highlight only while the owner points at the draft,
  // and only on the edited words: "agent" did not change.
  const activeHighlight = () =>
    page.evaluate(() =>
      [...(CSS.highlights.get('humagent-draft-active') ?? [])].map(String),
    );
  expect(await activeHighlight()).toEqual([]);
  await firstRow.hover();
  await expect
    .poll(async () => (await activeHighlight()).join('|'))
    .toMatch(/Give/);
  expect((await activeHighlight()).join('|')).not.toContain('agent');
  await page.mouse.move(0, 0);
  await expect.poll(activeHighlight).toEqual([]);

  await selectWord(page, 'feedback');
  await expect(composer(page).getByRole('alert')).toHaveText(
    'Selected text is unavailable in the source.',
  );
  await expect(panel(page)).toBeHidden();
  await expect(composer(page).getByRole('listitem')).toHaveCount(2);

  await selectWord(page, 'agent');
  await field(page).fill('Explain this word.');
  await field(page).press('Enter');
  const commentRow = draftRow(page, 'Explain this word.');
  await expect(commentRow.getByRole('checkbox')).toBeChecked();
  expect(
    await page.evaluate(() =>
      [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
    ),
  ).toEqual([first, 'agent']);

  await headline.evaluate((element, original) => {
    element.replaceChildren(
      document.createTextNode(original.slice(0, 12)),
      document.createTextNode(original.slice(12)),
    );
  }, before);
  await expect(headline).toHaveText(before);
  await expect(firstRow.getByRole('checkbox')).not.toBeChecked();
  await expect(commentRow.getByRole('checkbox')).toBeChecked();
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual([before, 'agent']);
  await headline.evaluate((element, original) => {
    element.textContent = original;
  }, before);
  await expect(headline).toHaveText(first);
  await expect(firstRow.getByRole('checkbox')).toBeChecked();

  const rowEdit = firstRow.getByRole('button', { name: /Edit review/ });
  const noteEdit = commentRow.getByRole('button', { name: /Edit review/ });
  await rowEdit.focus();
  await expect(markerFor(page, editComment)).toHaveAttribute(
    'data-highlighted',
    '',
  );
  await noteEdit.focus();
  await expect(markerFor(page, 'Explain this word.')).toHaveAttribute(
    'data-highlighted',
    '',
  );
  await expect(markerFor(page, editComment)).not.toHaveAttribute(
    'data-highlighted',
  );
  await rowEdit.hover();
  await expect(markerFor(page, editComment)).toHaveAttribute(
    'data-highlighted',
    '',
  );
  await expect(page.locator('.selection-box')).toHaveCount(1);
  await rowEdit.click();
  await expect(editNote).toHaveValue(editComment);
  await expect(editSave).toBeDisabled();
  await inline(page).fill(before);
  await expect(editSave).toBeEnabled();
  await editSave.click();
  await expect(headline).toHaveText(before);
  await expect(firstRow.locator('.text-diff del')).toHaveCount(0);
  await rowEdit.click();
  await expect(editNote).toHaveValue(editComment);
  await inline(page).fill(first);
  await editSave.click();
  await expect(headline).toHaveText(first);

  await textEdit(page, '#headline', 'A later headline', true);
  await expect(headline).toHaveText('A later headline');
  await draftRow(page, 'A later headline')
    .getByRole('button', { name: /Delete review/ })
    .click();
  await expect(headline).toHaveText(first);

  await textEdit(page, '#edits > p', 'Revised stable copy');
  await comment(page, '#removed > p', 'Review this deleted target.');
  await field(page).press('Enter');
  await expect(markers(page)).toHaveCount(5);
  const { client } = ownerClient(opened);
  await client.saveDraft({
    review: {
      tool: 'comment',
      targets: [{ id: 'elsewhere' }],
      changes: [],
      context: { page: source + '.other', revision: 'other-revision' },
      summary: {
        title: 'Comment',
        items: [],
        comment: 'Draft from another page.',
      },
    },
  });
  const other = draftRow(page, 'Draft from another page.').getByRole(
    'checkbox',
  );
  await expect(other).toBeChecked();
  await other.uncheck();

  fs.writeFileSync(
    source,
    html
      .replace('<p>Stable copy</p>', '<p>Added copy</p><p>Stable copy</p>')
      .replace('<p>Deleted copy</p>', ''),
  );
  await page.reload();
  await humagent.ready();
  await openComposer(page);
  await expect(headline).toHaveText(first);
  await expect(page.locator('#edits > p:last-child')).toHaveText(
    'Revised stable copy',
  );
  await expect(page.locator('#edits > p:first-child')).toHaveText('Added copy');
  await expect(markers(page)).toHaveCount(4);
  const missing = draftRow(page, 'Review this deleted target.');
  const warning = missing.getByText('Not found on this page', { exact: true });
  await expect(warning).toBeVisible();
  await expect(missing.getByRole('checkbox')).not.toBeChecked();
  await expect(other).not.toBeChecked();
  const stable = draftRow(page, 'Revised stable copy').getByRole('checkbox');
  await stable.uncheck();
  await page
    .locator('#edits > p:last-child')
    .evaluate((p) => p.before(document.createElement('p')));
  await expect(page.locator('#edits > p')).toHaveCount(3);
  await expect(stable).not.toBeChecked();
  await expect(page.locator('#edits > p:last-child')).toHaveText(
    'Revised stable copy',
  );
  await stable.check();

  const receive = await humagent.wait(source);
  const send = composer(page).getByRole('button', {
    name: 'Send',
    exact: true,
  });
  const restored = await page.locator('#removed').evaluateHandle((element) => {
    const target = document.createElement('p');
    target.textContent = 'Deleted copy';
    element.append(target);
    return target;
  });
  await expect(missing.getByRole('checkbox')).toBeChecked();
  await send.evaluate((button, target) => {
    target.remove();
    (button as HTMLButtonElement).click();
  }, restored);
  const delivery = await receive();
  if (!('receipt' in delivery)) throw new Error('Missing receipt');
  expect(delivery.feedback[0].reviews).toMatchObject([
    {
      tool: 'comment',
      summary: { comment: 'Keep these controls discoverable.' },
    },
    {
      tool: 'text-edit',
      changes: [
        {
          type: 'text',
          target: 0,
          oldValue: before,
          value: first,
          order: 3,
        },
      ],
      summary: {
        comment: editComment,
        items: [{ label: 'Text', oldValue: before, value: first }],
      },
    },
    {
      tool: 'comment',
      targets: [
        {
          anchor: {
            start: 10,
            end: 15,
            quote: 'agent',
            prefix: 'Show your ',
            suffix: ' what you mean',
          },
        },
      ],
      summary: { comment: 'Explain this word.' },
    },
    {
      tool: 'text-edit',
      changes: [{ type: 'text', value: 'Revised stable copy', order: 5 }],
    },
  ]);
  await expect(missing.getByRole('checkbox')).not.toBeChecked();
  await expect(other).not.toBeChecked();

  const next = await humagent.wait(source, '--done', delivery.receipt);
  await missing.getByRole('checkbox').check();
  await page
    .locator('#removed')
    .evaluate((element, target) => element.append(target), restored);
  await expect(warning).toBeHidden();
  await page
    .getByText('Deleted copy', { exact: true })
    .evaluate((element) => element.remove());
  await expect(warning).toBeVisible();
  await expect(missing.getByRole('checkbox')).toBeChecked();
  await send.click();
  const second = await next();
  if (!('receipt' in second)) throw new Error('Missing receipt');
  expect(second.feedback[0].reviews).toMatchObject([
    {
      tool: 'comment',
      targets: [{ text: 'Deleted copy', found: false }],
      summary: { comment: 'Review this deleted target.' },
    },
  ]);
  await expect(missing).toHaveCount(0);
  await expect(other).not.toBeChecked();

  await textEdit(page, '#headline', '');
  await expect(headline).toHaveText('');
  await expect
    .poll(() =>
      headline.evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBe(0);
  const emptyEdit = draftRow(page, before);
  await expect(emptyEdit.getByRole('checkbox')).toBeChecked();
  await markers(page).click();
  await expect(inline(page)).toHaveText('');
  await expect(inline(page)).toBeFocused();
  await inline(page).press('Escape');
  await emptyEdit.getByRole('button', { name: /Delete review/ }).click();
  await expect(headline).toHaveText(before);

  await headline.evaluate((element) => {
    element.textContent = 'cat dog';
  });
  await textEdit(page, '#headline', 'cat dog cat');
  await openComposer(page);
  await headline.evaluate((element) => {
    document.body.prepend(element);
    const range = document.createRange();
    range.selectNode(element);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(composer(page).getByRole('alert')).toHaveText(
    'Selected text is unavailable in the source.',
  );
  await expect(panel(page)).toBeHidden();
  await expect(composer(page).getByRole('listitem')).toHaveCount(2);

  await selectWord(page, 'cat', true);
  await expect(composer(page).getByRole('alert')).toHaveText(
    'Selected text is unavailable in the source.',
  );
  await expect(panel(page)).toBeHidden();
  await expect(composer(page).getByRole('listitem')).toHaveCount(2);

  await draftRow(page, 'cat dog cat')
    .getByRole('button', { name: /Delete review/ })
    .click();
  await expect(headline).toHaveText('cat dog');

  await headline.evaluate((element) => {
    element.textContent = 'cat then dog';
  });
  await selectWord(page, 'cat');
  await field(page).fill('Review the original cat.');
  await field(page).press('Enter');
  const originalCat = draftRow(page, 'Review the original cat.');
  await expect(originalCat.getByRole('checkbox')).toBeChecked();
  const extended = 'Before cat then dog after';
  await textEdit(page, '#headline', extended);
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual(['cat', extended]);
  await draftRow(page, extended)
    .getByRole('button', { name: /Delete review/ })
    .click();
  await expect(headline).toHaveText('cat then dog');

  await textEdit(page, '#headline', 'cat then cat then fox');
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual(['cat then cat then fox']);
  await draftRow(page, 'cat then cat then fox')
    .getByRole('button', { name: /Delete review/ })
    .click();
  await originalCat.getByRole('button', { name: /Delete review/ }).click();

  await headline.evaluate((element) => {
    element.textContent = 'a cat. b cat!';
  });
  await selectWord(page, 'cat', true);
  await field(page).fill('Review the second cat.');
  await field(page).press('Enter');
  await textEdit(page, '#headline', 'New cat ending');
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual(['cat', 'New cat ending']);
  await draftRow(page, 'New cat ending')
    .getByRole('button', { name: /Delete review/ })
    .click();
  await draftRow(page, 'Review the second cat.')
    .getByRole('button', { name: /Delete review/ })
    .click();

  await headline.evaluate((element) => {
    const emphasis = document.createElement('em');
    emphasis.textContent = 'copy';
    element.replaceChildren('Split ', emphasis);
  });
  const mixedTitle = 'Split text with independent changes';
  const { reviewId } = await client.saveDraft({
    review: {
      ...review,
      targets: [
        { id: 'headline', text: 'Split copy', anchor: { quote: 'Split copy' } },
      ],
      changes: [
        {
          id: 'earlier-style',
          type: 'style',
          target: 0,
          value: { color: 'red', 'font-weight': '500' },
        },
        { id: 'text', type: 'text', target: 0, value: 'Skipped text' },
        {
          id: 'later-style',
          type: 'style',
          target: 0,
          value: { color: 'blue' },
        },
        {
          id: 'title',
          type: 'attribute',
          target: 0,
          value: { name: 'title', value: 'Independent title' },
        },
      ],
      summary: { title: mixedTitle, items: [] },
    },
  });
  const mixed = draftRow(page, mixedTitle);
  await expect(mixed.getByText('Not found on this page')).toBeVisible();
  await expect(mixed.getByRole('checkbox')).not.toBeChecked();
  await expect(headline).toHaveText('Split copy');
  await expect(headline).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(headline).toHaveCSS('font-weight', '500');
  await expect(headline).toHaveAttribute('title', 'Independent title');
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual(['Split copy']);
  await markers(page).click();
  await expect(editPanel).toBeVisible();
  await expect(editPanel).toContainText(mixedTitle);
  await expect(inline(page)).toHaveCount(0);
  await editPanel.getByRole('button', { name: 'Close' }).click();

  const receiveMixed = await humagent.wait(source, '--done', second.receipt);
  await mixed.getByRole('checkbox').check();
  const mixedSend = page.waitForRequest(`**${RPC_PATH}/send`);
  await send.click();
  const sentMixed = (await mixedSend).postDataJSON() as Input<'send'>;
  expect(sentMixed.resolution?.reviews[reviewId]?.unresolved).toEqual([0]);
  const deliveredMixed = await receiveMixed();
  if (!('receipt' in deliveredMixed)) throw new Error('Missing receipt');
  expect(deliveredMixed.feedback[0].reviews).toMatchObject([
    { id: reviewId, targets: [{ found: false }] },
  ]);
  await humagent.wait(source, '--done', deliveredMixed.receipt);
  await expect(headline).not.toHaveAttribute('title');
});

test('a migrated text edit uses a valid index for repeated quotes and highlights a unique shifted quote', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.demo();
  await openComposer(page);
  const source = opened.source.value;
  const { dataDirectory } = await humagent
    .run('status')
    .result<{ dataDirectory: string }>();
  await humagent.stop();
  const legacy = legacyFile(
    5,
    { kind: 'file', value: source, network: false },
    opened.session,
  );
  fs.writeFileSync(
    source,
    fs
      .readFileSync(source, 'utf8')
      .replace(
        /<h1 id="headline">[^<]+<\/h1>/,
        '<article id="legacy-edits"><h1>Earlier heading</h1><h1><b></b><i></i>Original</h1><p id="index-only"><b></b><i></i>Index only</p></article>',
      ),
  );
  const file = legacy.file;
  const draft = file.session.pending[0]!;
  const { id: _, text: _text, ...target } = legacy.legacyTarget;
  fs.writeFileSync(
    path.join(dataDirectory, 'sessions', opened.session + '.json'),
    JSON.stringify({
      ...file,
      session: {
        ...file.session,
        pending: [
          {
            ...draft,
            review: {
              ...draft.review,
              target: {
                ...target,
                selector: '#legacy-edits > h1:nth-of-type(2)',
              },
            },
          },
          {
            ...draft,
            review: {
              ...draft.review,
              id: 'index-only-edit',
              target: { id: 'index-only', textNode: 2 },
              data: { before: 'Index only', after: 'Index-only preview' },
            },
          },
        ],
        feedback: [],
        delivery: undefined,
      },
    }),
  );
  const resumed = await humagent.demo();
  await openComposer(page);
  expect(resumed.session).toBe(opened.session);
  const edited = page.locator('#legacy-edits > h1').last();
  const indexTitle = 'Index-only preview';
  const indexMarker = markerFor(page, 'Index-only preview');
  const quoteMarker = markerFor(page, 'Original →');
  await expect(edited).toHaveText('Replacement');
  await expect(edited.locator('b, i')).toHaveCount(2);
  await expect(draftRow(page, 'Replacement')).toBeVisible();
  await quoteMarker.click();
  await expect(inline(page)).toHaveText('Replacement');
  await inline(page).fill('Refined legacy edit');
  await inline(page).press('Enter');
  const refined = draftRow(page, 'Refined legacy edit');
  await expect(refined).toBeVisible();
  await expect(edited).toHaveText('Refined legacy edit');

  await edited.evaluate((element) =>
    element.prepend(document.createElement('span')),
  );
  await expect(edited).toHaveText('Original');
  await expect(refined.getByRole('checkbox')).not.toBeChecked();
  await expect(quoteMarker).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual(['Original']);

  await quoteMarker.click();
  const reviewPanel = page.getByRole('dialog', { name: /^(Edit )?Text edit$/ });
  await expect(
    refined.getByRole('button', { name: /Edit review/ }),
  ).toBeDisabled();
  await expect(reviewPanel).toContainText('Refined legacy edit');
  await expect(inline(page)).toHaveCount(0);
  await reviewPanel.getByRole('button', { name: 'Close' }).click();

  await edited.evaluate((element) => {
    const repeated = document.createElement('em');
    repeated.textContent = ' Original';
    element.append(repeated);
  });
  await expect(quoteMarker).toHaveCount(0);
  await expect(refined.getByRole('checkbox')).not.toBeChecked();
  await expect(edited).toHaveText('Original Original');
  await expect
    .poll(() => page.evaluate(() => CSS.highlights.get('humagent-draft')?.size))
    .toBe(0);

  await edited.locator(':scope > span').evaluate((element) => element.remove());
  await expect(edited).toHaveText('Refined legacy edit Original');
  await expect(refined.getByRole('checkbox')).toBeChecked();
  await expect(quoteMarker).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual(['Refined legacy edit']);

  await edited.evaluate((element) => {
    (element.childNodes[2] as Text).data = 'Original and more';
  });
  await expect(edited).toHaveText('Original and more Original');
  await expect(refined.getByRole('checkbox')).not.toBeChecked();
  await expect(quoteMarker).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get('humagent-draft') ?? [])].map(String),
      ),
    )
    .toEqual(['Original']);

  const { client } = ownerClient(resumed);
  const indexEdit = draftRow(page, indexTitle);
  const indexCheck = indexEdit.getByRole('checkbox');
  const indexText = page.locator('#index-only');
  const { session } = await client.view({});
  const cover = () =>
    client.saveDraft({
      review: {
        tool: 'comment',
        targets: [{ id: 'index-only' }],
        changes: [
          { id: 'html', type: 'html', target: 0, value: '<em>Cover</em>' },
        ],
        context: session.pending[0].context,
        summary: { title: 'Cover the index-only text', items: [] },
      },
    });
  await expect(indexText).toHaveText('Index-only preview');
  await expect(indexMarker).toBeVisible();
  const coveredStatus = indexEdit.getByText('Hidden by another draft');
  const covering = await cover();
  await expect(indexText).toHaveText('Cover');
  await expect(indexMarker).toHaveCount(0);
  await expect(coveredStatus).toBeVisible();
  await expect(indexCheck).toBeChecked();
  await client.removeDraft({ id: covering.reviewId });
  await expect(indexMarker).toBeVisible();
  await expect(coveredStatus).toBeHidden();
  await cover();
  await expect(coveredStatus).toBeVisible();
  await expect(indexCheck).toBeChecked();
  const receive = await humagent.wait(source);
  await composer(page)
    .getByRole('button', { name: 'Send', exact: true })
    .click();
  const delivery = await receive();
  if (!('receipt' in delivery)) throw new Error('Missing receipt');
  const indexDelivery = delivery.feedback[0].reviews.find(
    ({ id }) => id === 'index-only-edit',
  );
  expect(indexDelivery?.targets).toEqual([
    expect.objectContaining({ id: 'index-only' }),
  ]);
  expect(indexDelivery?.targets[0]).not.toHaveProperty('found');
});

test('hidden and covered targets agree with markers and Send, and an open pill clears bar errors', async ({
  page,
  humagent,
}) => {
  const opened = await humagent.demo();
  await openComposer(page);
  const { client } = ownerClient(opened);
  await page.evaluate(() => {
    const group = document.createElement('div');
    group.style.cssText = 'position: fixed; top: 160px; left: 40px';
    group.innerHTML = `
      <article id="replaced"><p id="inside-html">Replaced copy</p></article>
      <article id="hidden"><p id="inside-remove">Hidden copy</p></article>
      <p id="quoted">Visible text <span id="quoted-span">Quoted copy</span></p>
      <dialog open id="dialog" style="position: static; margin: 0"><p id="in-dialog">Dialog copy</p></dialog>`;
    document.body.append(group);
  });
  const context = await page
    .locator('#__humagent-bootstrap')
    .evaluate(
      (element) =>
        JSON.parse(element.textContent!) as { page: string; revision: string },
    );
  const draft = (
    title: string,
    target: string,
    changes: Input<'saveDraft'>['review']['changes'] = [],
    quote?: string,
  ) =>
    client.saveDraft({
      review: {
        tool: 'comment',
        targets: [{ id: target, ...(quote ? { anchor: { quote } } : {}) }],
        changes,
        context: { page: context.page, revision: context.revision },
        summary: { title, items: [] },
      },
    });
  const covers = () =>
    Promise.all([
      draft('Replace the contents', 'replaced', [
        { id: 'html', type: 'html', target: 0, value: '<em>Preview copy</em>' },
      ]),
      draft('Hide the section', 'hidden', [
        { id: 'remove', type: 'remove', target: 0, value: true },
      ]),
      draft('Hide the quoted span', 'quoted-span', [
        { id: 'remove', type: 'remove', target: 0, value: true },
      ]),
    ]);
  const affected = [
    'Review the replaced copy',
    'Review the hidden copy',
    'Review the quoted copy',
  ];
  const row = (title: string) => draftRow(page, title);
  const check = (title: string) => row(title).getByRole('checkbox');
  const warning = (title: string) =>
    row(title).getByText('Hidden by another draft');
  const marker = (title: string) => markerFor(page, title);

  await draft(affected[2]!, 'quoted', [], 'Quoted copy');
  await expect(marker(affected[2]!)).toBeVisible();
  // A target that the app hides stays checked and is not reported as missing.
  const dialogTitle = 'Review the dialog copy';
  await draft(dialogTitle, 'in-dialog');
  await expect(marker(dialogTitle)).toBeVisible();
  await page
    .locator('#dialog')
    .evaluate((dialog: HTMLDialogElement) => dialog.close());
  await expect(marker(dialogTitle)).toHaveCount(0);
  await expect(
    row(dialogTitle).getByText('Hidden', { exact: true }),
  ).toBeVisible();
  await expect(check(dialogTitle)).toBeChecked();
  const covering = await covers();
  await draft(affected[0]!, 'inside-html');
  await draft(affected[1]!, 'inside-remove');
  await expect(page.locator('#replaced')).toHaveText('Preview copy');
  // A page that reverts foreign changes in its own observer cannot hold the page in microtasks.
  const reverts = await page.evaluate(async () => {
    const element = document.getElementById('replaced')!;
    const source = '<p id="inside-html">Replaced copy</p>';
    let count = 0;
    const observer = new MutationObserver(() => {
      if (element.innerHTML === source) return;
      count++;
      element.innerHTML = source;
    });
    observer.observe(element, { childList: true, subtree: true });
    element.innerHTML = source;
    await new Promise((resolve) => setTimeout(resolve, 100));
    observer.disconnect();
    return count;
  });
  expect(reverts).toBeGreaterThan(0);
  await expect(page.locator('#replaced')).toHaveText('Preview copy');
  await expect(page.locator('#hidden')).toBeHidden();
  await expect(page.locator('#quoted')).toBeVisible();
  await expect(page.locator('#quoted-span')).toBeHidden();
  await expect(marker('Hide the section')).toBeVisible();
  await expect(marker('Hide the quoted span')).toBeVisible();
  for (const title of affected) {
    await expect(warning(title)).toBeVisible();
    await expect(check(title)).toBeChecked();
    await expect(marker(title)).toHaveCount(0);
  }

  for (const { reviewId } of covering)
    await client.removeDraft({ id: reviewId });
  for (const title of affected) {
    await expect(warning(title)).toBeHidden();
    await expect(check(title)).toBeChecked();
    await expect(marker(title)).toBeVisible();
  }

  // Position the review just above the dock so increasing its height would cover the panel.
  const summary = panel(page);
  const receive = await humagent.wait(opened.source.value);
  const dock = page.locator('.composer');
  await marker(affected[0]!).click();
  const { height } = (await summary.boundingBox())!;
  const { y } = (await dock.boundingBox())!;
  await page.locator('#inside-html').evaluate(
    (el: HTMLElement, top) => {
      el.style.cssText = `position: fixed; margin: 0; right: 24px; top: ${top}px; height: 20px;`;
    },
    y - height - 50,
  );
  const panelGap = async () => {
    const box = (await summary.boundingBox())!;
    return (await dock.boundingBox())!.y - box.y - box.height;
  };
  await expect.poll(panelGap).toBeGreaterThanOrEqual(9);
  await expect.poll(panelGap).toBeLessThan(30);
  await page.route(
    `**${RPC_PATH}/send`,
    (route) =>
      route.fulfill({
        status: 400,
        json: {
          error: 'INVALID_INPUT',
          message:
            'A composer error with enough text to expand the dock. '.repeat(5),
        },
      }),
    { times: 1 },
  );
  const send = composer(page).getByRole('button', {
    name: 'Send',
    exact: true,
  });
  await send.evaluate((button: HTMLButtonElement) => button.click());
  await expect(composer(page).getByRole('alert')).toBeVisible();
  await expect
    .poll(async () => (await dock.boundingBox())!.y)
    .toBeLessThan(y - 30);
  await expect.poll(panelGap).toBeGreaterThanOrEqual(9);
  const viewport = page.viewportSize()!;
  await page.locator('#inside-html').evaluate((el: HTMLElement) => {
    el.style.top = '24px';
  });
  await page.setViewportSize({ width: 350, height: 125 });
  await expect(summary).toBeVisible();
  await expect.poll(panelGap).toBeGreaterThanOrEqual(9);
  await expect
    .poll(async () => (await summary.boundingBox())!.y)
    .toBeGreaterThanOrEqual(0);
  await page.setViewportSize(viewport);
  await summary.press('Escape');

  await covers();
  for (const title of affected) {
    await expect(warning(title)).toBeVisible();
    await expect(check(title)).toBeChecked();
  }
  await send.click();
  const delivered = await receive();
  if (!('receipt' in delivered)) throw new Error('Missing receipt');
  expect(delivered.feedback[0].reviews).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        summary: { title: affected[0], items: [] },
        targets: [{ id: 'inside-html' }],
      }),
      expect.objectContaining({
        summary: { title: affected[1], items: [] },
        targets: [{ id: 'inside-remove' }],
      }),
      expect.objectContaining({
        summary: { title: affected[2], items: [] },
        targets: [{ id: 'quoted', anchor: { quote: 'Quoted copy' } }],
      }),
      expect.objectContaining({
        summary: { title: dialogTitle, items: [] },
        targets: [{ id: 'in-dialog' }],
      }),
    ]),
  );
});
