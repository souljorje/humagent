import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { LIVE_PATH, type OpenOnlyResult, RPC_PATH } from '../../src/protocol';
import { ownerClient } from '../fixtures';
import { expect, openComposer, test, toggle } from './fixtures';

const fixture = fileURLToPath(
  new URL('../../examples/app/server.ts', import.meta.url),
);
const original = 'A section that updates every second';
const preview = 'A preview that survives app updates';
const comment = 'Keep this section moving.';

test('a running app keeps its previews, route, transports, and latest answers through CLI delivery', async ({
  page,
  browser,
  browserName,
  humagent,
}) => {
  const app = spawn(process.execPath, [fixture, '0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(app, 'exit');
  const lines = createInterface({ input: app.stdout });
  try {
    const origin = await Promise.race([
      once(lines, 'line').then(([line]) => String(line)),
      exited.then(([code]) => {
        throw new Error(`App fixture exited with ${code}`);
      }),
    ]);
    const entry = '/review?sample=1';
    const source = origin + entry;
    const opened = await humagent
      .run(source, '--no-open', '--no-wait')
      .result<OpenOnlyResult>();
    const { origin: proxy, client } = ownerClient(opened);
    const sockets = new Set<string>();
    page.on('websocket', (socket) =>
      sockets.add(new URL(socket.url()).pathname),
    );
    const documentResponse = page.waitForResponse(proxy + entry);
    const fragment = page.waitForResponse(proxy + '/fragment');
    const transientRoute = '#/different';
    await page.addInitScript((transientRoute) => {
      Object.defineProperty(window, 'navigation', { value: undefined });
      // A page listener can stop popstate after Humagent's capture listener.
      window.addEventListener('popstate', (event) => {
        if (location.hash === transientRoute) event.stopImmediatePropagation();
      });
    }, transientRoute);
    await page.goto(opened.url);
    await humagent.ready();
    expect(page.url()).toBe(proxy + entry);
    expect(proxy).not.toBe(origin);
    const policy = (await documentResponse).headers()[
      'content-security-policy'
    ];
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain('unsafe-inline');
    expect(await (await fragment).body()).toEqual(
      Buffer.from(await (await fetch(origin + '/fragment')).arrayBuffer()),
    );
    await expect(page.locator('#fragment')).toHaveText('Fragment: café & tea');
    await expect(page.locator('#socket')).toHaveText('Echo: connected');
    await expect(page.locator('#events')).toHaveText(/^Event \d+$/);
    expect(sockets).toEqual(new Set(['/socket', LIVE_PATH]));

    const updates = page.locator('#updates');
    const headline = page.locator('[data-headline]');
    const markers = page.locator('.marker');
    const composer = page.getByRole('region', { name: 'Feedback composer' });
    const draft = (text: string) =>
      composer
        .getByRole('listitem')
        .filter({ hasText: text })
        .or(
          composer.getByRole('listitem').filter({
            has: page.locator(
              '.text-diff[aria-label*=' + JSON.stringify(text) + ']',
            ),
          }),
        );
    const form = page.getByRole('form', { name: 'Release notes' });
    const note = form.getByRole('textbox', { name: 'Release note' });
    const section = page.locator('main section');
    const boxes = page.locator('.selection-box:visible');
    const saveAnswers = form.getByRole('button', { name: 'Save answers' });

    await expect(updates).toHaveText('Pause updates');
    await openComposer(page);
    await headline.click({ position: { x: 510, y: 12 } });
    await saveAnswers.click({ modifiers: ['Shift'] });
    await expect(boxes).toHaveCount(2);
    const selectedAt = await section.getAttribute('data-tick');
    await expect(section).not.toHaveAttribute('data-tick', selectedAt!);
    await expect(boxes).toHaveCount(2);
    const field = page
      .getByRole('dialog')
      .getByRole('textbox', { name: 'Comment' });
    await field.fill(comment);
    const openedAt = await section.getAttribute('data-tick');
    await expect(section).not.toHaveAttribute('data-tick', openedAt!);
    await expect(boxes).toHaveCount(2);
    await field.press('Enter');
    await expect(draft(comment)).toBeVisible();
    const selectedDrafts = (await client.view({})).session.pending;
    expect(selectedDrafts).toHaveLength(1);
    expect(selectedDrafts[0].targets.map(({ text }) => text)).toEqual([
      original,
      'Save answers',
    ]);

    await toggle(page).click();
    await updates.click();
    await expect(updates).toHaveText('Resume updates');
    await headline.dblclick({ position: { x: 20, y: 12 } });
    const inline = page.getByRole('textbox', { name: 'Edit text' });
    await inline.fill(preview);
    await inline.press('Enter');
    await expect(headline).toHaveText(preview);
    await expect(markers).toHaveCount(2);

    const samples = await page.evaluate(
      async ({ preview, original }) => {
        const frame = () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        await frame();
        const durations: number[] = [];
        const collect = (entries: readonly PerformanceEntry[]) => {
          for (const entry of entries)
            if (entry.name === 'humagent:preview')
              durations.push(entry.duration);
        };
        const observer = new PerformanceObserver((list) =>
          collect(list.getEntries()),
        );
        observer.observe({ type: 'measure' });
        const shadow =
          document.querySelector('[data-humagent-ui]')!.shadowRoot!;
        const remaining = () =>
          [...shadow.querySelectorAll('.marker')].filter((marker) =>
            marker.checkVisibility(),
          ).length;
        const main = document.querySelector('main')!;
        const toggle = document.querySelector<HTMLButtonElement>('#updates')!;
        const losses: (string | undefined)[] = [];

        // The stream updates another h2 outside the saved selector's ancestry.
        const events = document.querySelector('#events')!;
        const originalEvent = events.textContent;
        while (events.textContent === originalEvent) await frame();
        (events.firstChild as Text).appendData(' received');
        await frame();
        collect(observer.takeRecords());
        const unrelated = durations.length;

        let tick = main.firstElementChild?.getAttribute('data-tick');
        let replacements = 0;
        toggle.click();
        while (replacements < 3) {
          await frame();
          const next = main.firstElementChild?.getAttribute('data-tick');
          if (tick !== next) replacements++;
          tick = next;
          if (
            main.querySelector('[data-headline]')?.textContent !== preview ||
            remaining() !== 2
          )
            losses.push(tick ?? undefined);
        }
        toggle.click();
        await frame();
        collect(observer.takeRecords());
        const replacementsMeasured = durations.length;

        const stranded = main.querySelector('[data-headline]')!;
        stranded.textContent = 'Temporarily different source text';
        await frame();
        const missing = remaining();
        (stranded.firstChild as Text).data = original;
        await frame();
        const recovered = remaining();
        const section = main.firstElementChild!;
        const id = section.id;
        section.id = 'different-section';
        await frame();
        const withoutScope = remaining();
        section.id = id;
        await frame();
        const withScope = remaining();
        observer.disconnect();
        return {
          unrelated,
          losses,
          durations: durations.slice(0, replacementsMeasured),
          missing,
          recovered,
          withoutScope,
          withScope,
        };
      },
      { preview, original },
    );
    expect(samples.unrelated).toBe(0);
    expect(samples.losses).toEqual([]);
    expect(samples.durations.length).toBeGreaterThanOrEqual(3);
    expect(samples.missing).toBe(0);
    expect(samples.recovered).toBe(2);
    expect(samples.withoutScope).toBe(0);
    expect(samples.withScope).toBe(2);
    const durations = samples.durations.toSorted((a, b) => a - b);
    const middle = Math.floor(durations.length / 2);
    const median =
      durations.length % 2
        ? durations[middle]
        : (durations[middle - 1] + durations[middle]) / 2;
    console.log(
      `${browserName} ${browser.version()} on ${process.platform}/${process.arch}, 2 drafts, ${durations.length} samples (ms), median ${median.toFixed(2)}, p95 ${durations[Math.ceil(durations.length * 0.95) - 1].toFixed(2)}, max ${durations.at(-1)!.toFixed(2)}`,
    );

    const previousDrafts = (await client.view({})).session.pending;
    expect(previousDrafts.map(({ context }) => context.page)).toEqual([
      source,
      source,
    ]);
    const revision = previousDrafts[0].context.revision;

    // Matching content on a new hash route cannot inherit the selection.
    await openComposer(page);
    await headline.click({ position: { x: 85, y: 12 } });
    await expect(boxes).toHaveCount(1);
    await page.evaluate(() => history.pushState(null, '', '#/selection'));
    await expect(headline).toHaveText(original);
    await expect(boxes).toHaveCount(0);
    await expect(field).toHaveValue('');
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Save' }),
    ).toBeDisabled();
    await field.press('Escape');
    await page.goBack();
    await expect(markers).toHaveCount(2);
    await expect(boxes).toHaveCount(0);
    await toggle(page).click();

    // Both hashchange events arrive after the app returns to the original page.
    const hashRoundTrip = (target?: string) =>
      page.evaluate(
        ({ transientRoute, target }) =>
          new Promise<void>((resolve) => {
            function returned(event: HashChangeEvent) {
              if (new URL(event.oldURL).hash !== transientRoute) return;
              window.removeEventListener('hashchange', returned);
              resolve();
            }
            window.addEventListener('hashchange', returned);
            location.hash = transientRoute;
            location.hash = '';
            if (target) document.querySelector<HTMLElement>(target)!.click();
          }),
        { transientRoute, target },
      );

    await openComposer(page);
    await page.getByRole('heading', { name: 'Local app review' }).click();
    await field.fill('An editor opened on the earlier route.');
    await expect(boxes).toHaveCount(1);
    await hashRoundTrip();
    await expect(markers).toHaveCount(2);
    await expect(field).toHaveValue('An editor opened on the earlier route.');
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Save' }),
    ).toBeDisabled();
    await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(
      'Target unavailable. Cancel this edit and inspect the page.',
    );
    await expect(boxes).toHaveCount(0);
    expect((await client.view({})).session.pending).toHaveLength(2);
    await field.press('Escape');

    await openComposer(page);
    await hashRoundTrip('[data-headline]');
    await expect(boxes).toHaveCount(1);
    await expect(field).toBeVisible();
    await field.press('Escape');
    await toggle(page).click();
    await page.evaluate(() =>
      history.replaceState(null, '', location.pathname + location.search),
    );

    const details = '/details?tab=live#review';
    // The fragment is not part of the page.
    const detailsPage = '/details?tab=live';
    await page.getByRole('link', { name: 'Details' }).click();
    await expect(page).toHaveURL(proxy + details);
    await expect(page.locator('#details-heading')).toHaveText('Live details');
    await expect(markers).toHaveCount(0);
    await openComposer(page);
    await expect(composer.getByText('Other page', { exact: true })).toHaveCount(
      2,
    );
    await expect(composer.getByText('Not found on this page')).toHaveCount(0);
    for (const text of [comment, preview])
      await expect(draft(text).getByRole('checkbox')).toBeChecked();
    const sourceEvent = await page.locator('#events').textContent();
    await expect(page.locator('#events')).not.toHaveText(sourceEvent!);
    await toggle(page).click();
    await page.getByRole('button', { name: 'Ping' }).click();
    await expect(page.locator('#socket')).toHaveText('Echo: ping');

    await openComposer(page);
    await page.locator('#details-heading').click();
    await field.fill('Note from the details route.');
    await field.press('Enter');
    await expect(markers).toHaveCount(1);
    expect(
      (await client.view({})).session.pending.at(-1)?.context,
    ).toMatchObject({
      page: origin + detailsPage,
      revision,
    });
    await page.reload();
    await humagent.ready();
    await openComposer(page);
    await expect(page).toHaveURL(proxy + details);
    await expect(markers).toHaveCount(1);
    await draft('Note from the details route.').getByRole('checkbox').uncheck();
    await page.goBack();
    await expect(page).toHaveURL(proxy + entry);
    await expect(markers).toHaveCount(2);
    await expect(headline).toHaveText(preview);
    await openComposer(page);
    await expect(
      draft('Note from the details route.').getByText('Other page'),
    ).toBeVisible();
    await expect(
      draft('Note from the details route.').getByRole('checkbox'),
    ).not.toBeChecked();
    await toggle(page).click();
    if ((await updates.textContent()) === 'Pause updates')
      await updates.click();

    // A link to a fragment keeps the markers, the drafts, and form restoration.
    await page.getByRole('link', { name: 'Jump to events' }).click();
    await expect(page).toHaveURL(proxy + entry + '#events');
    await expect(markers).toHaveCount(2);
    await expect(headline).toHaveText(preview);
    await openComposer(page);
    await expect(composer.getByText('Other page', { exact: true })).toHaveCount(
      1,
    );

    await note.fill('First answer');
    await expect(draft('First answer')).toBeVisible();
    expect((await client.view({})).session.pending.at(-1)).toMatchObject({
      tool: 'form',
      context: { page: source },
    });
    await toggle(page).click();
    const before = await section.getAttribute('data-tick');
    await updates.click();
    await expect(section).not.toHaveAttribute('data-tick', before!);
    await expect(note).toHaveValue('First answer');
    await updates.click();

    await openComposer(page);
    const deleting = Promise.withResolvers<void>();
    const allowDelete = Promise.withResolvers<void>();
    await page.route(
      `**${RPC_PATH}/removeDraft`,
      async (route) => {
        deleting.resolve();
        await allowDelete.promise;
        await route.continue();
      },
      { times: 1 },
    );
    await draft('First answer')
      .getByRole('button', { name: /Delete review/ })
      .click();
    await deleting.promise;
    try {
      await note.fill('Typed while deleting');
      await page.evaluate((hash) => {
        location.hash = hash;
      }, transientRoute);
      await expect(page).toHaveURL(proxy + entry + transientRoute);
    } finally {
      allowDelete.resolve();
    }
    const probe = await page.evaluate(() =>
      window.humagent!.submit({ data: { check: true } }),
    );
    expect(
      (await client.view({})).session.pending.filter(
        ({ tool }) => tool === 'form',
      ),
    ).toEqual([expect.objectContaining({ id: probe })]);
    await client.removeDraft({ id: probe });
    await expect(note).toHaveValue('Typed while deleting');
    await page.evaluate(() => {
      location.hash = 'events';
    });
    await toggle(page).click();

    await page.route(
      `**${RPC_PATH}/saveDraft`,
      (route) =>
        route.fulfill({
          status: 400,
          json: {
            error: 'INVALID_INPUT',
            message: 'Release note was refused.',
          },
        }),
      { times: 1 },
    );
    await note.fill('Latest answer');
    const failure = page.getByText(/Release note was refused\.$/);
    await expect(failure).toHaveCount(1);
    await expect(failure).toBeVisible();
    const refusedAt = await section.getAttribute('data-tick');
    await updates.click();
    await expect(section).not.toHaveAttribute('data-tick', refusedAt!);
    await expect(note).toHaveValue('Latest answer');
    await expect(failure).toHaveCount(1);
    await expect(failure).toBeVisible();
    await saveAnswers.click();
    await expect(failure).toBeHidden();
    await openComposer(page);
    await expect(draft('Latest answer')).toBeVisible();

    const receive = await humagent.wait(source);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    const delivered = await receive();
    if (!('receipt' in delivered)) throw new Error('Missing receipt');
    expect(delivered).toMatchObject({
      session: opened.session,
      feedback: [
        {
          reviews: [
            { tool: 'comment', summary: { comment } },
            {
              tool: 'text-edit',
              changes: [{ type: 'text', oldValue: original, value: preview }],
            },
            { tool: 'form', data: { note: 'Latest answer' } },
          ],
        },
      ],
    });
    const completed = await humagent
      .run(
        'wait',
        source,
        '--no-open',
        '--no-wait',
        '--done',
        delivered.receipt,
      )
      .result<OpenOnlyResult>();
    expect(completed.session).toBe(opened.session);
    await expect(markers).toHaveCount(0);
    await expect(headline).toHaveText(original);
  } finally {
    app.kill();
    await exited;
    lines.close();
  }
});
