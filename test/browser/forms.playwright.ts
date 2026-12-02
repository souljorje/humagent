import fs from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import {
  type Input,
  LIVE_PATH,
  type OpenOnlyResult,
  RPC_PATH,
} from '../../src/protocol';
import { fixture, ownerClient } from '../fixtures';
import {
  buildPluginFixture,
  clientPattern,
  expect,
  feedbackComposer,
  type Humagent,
  markerFor,
  openComposer,
  test,
  toggle,
} from './fixtures';

/** A page form that only these tests add to the demo page. */
const QUESTIONNAIRE = `
      <section aria-labelledby="answers-title">
        <h2 id="answers-title">Answer a page form</h2>
        <form
          aria-label="Launch questionnaire"
          data-humagent-form="launch"
          data-humagent-form-comment="Use these answers to revise the launch page."
        >
          <label>Launch goal <input name="goal" required /></label>
          <label>Team size <input name="team" type="number" min="1" /></label>
          <label>
            Launch channel
            <select name="channel">
              <option value="email">Email newsletter</option>
              <option value="web">Website</option>
            </select>
          </label>
          <button type="submit">Save answers</button>
        </form>
      </section>
`;
const withQuestionnaire = (html: string) =>
  html.replace(
    '<section class="receive"',
    QUESTIONNAIRE + '<section class="receive"',
  );

/** Open the demo with the test questionnaire. */
async function formsDemo(page: Page, humagent: Humagent) {
  const opened = await humagent
    .run('demo', '--no-open')
    .result<OpenOnlyResult>();
  const source = opened.source.value;
  fs.writeFileSync(source, withQuestionnaire(fs.readFileSync(source, 'utf8')));
  await page.goto(opened.url);
  await humagent.ready();
  return opened;
}

let pluginClient: string;

test.beforeAll(async () => {
  pluginClient = await buildPluginFixture();
});

const formOnPage = (page: Page) =>
  page.getByRole('form', { name: 'Launch questionnaire' });
const drafts = (page: Page) => feedbackComposer(page).getByRole('listitem');
const statusForForm = (form: ReturnType<typeof formOnPage>) =>
  form.getByRole('status');
const sendButton = (page: Page) =>
  page.getByRole('button', { name: 'Send', exact: true });

test('a plugin form validates and reopens, and Send carries the latest keyed answers after a pending save', async ({
  page,
  humagent,
}) => {
  // The example plugin Review brief loads only in tests.
  await page.route(clientPattern, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: pluginClient }),
  );
  const opened = await formsDemo(page, humagent);
  await openComposer(page);
  const source = opened.source.value;
  const { client } = ownerClient(opened);
  await openComposer(page);
  await page.locator('#headline').click();
  await page.getByRole('button', { name: 'Review brief' }).click();
  const panel = page.getByRole('dialog', { name: /^(Edit )?Review brief$/ });
  const audience = panel.getByRole('textbox', { name: 'Audience' });
  const priority = panel.getByRole('combobox', { name: 'Priority' });
  const comment = panel.getByRole('textbox', { name: 'Review comment' });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(panel.getByRole('alert')).toHaveText('Audience is required.');
  await expect(drafts(page)).toHaveCount(0);
  await audience.fill('New customers');
  await priority.selectOption({ label: 'No priority' });
  await comment.fill('Check this with marketing.');
  await comment.press('Enter');
  const brief = drafts(page).filter({ hasText: 'Review brief' });
  await expect(brief).toContainText('Priority: No priority');
  await markerFor(page, 'Review brief').click();
  await expect(audience).toHaveValue('New customers');
  await expect(priority.locator('option:checked')).toHaveText('No priority');
  await expect(comment).toHaveValue('Check this with marketing.');
  await panel.getByRole('button', { name: 'Cancel' }).click();

  const form = formOnPage(page);
  const goal = form.getByRole('textbox', { name: 'Launch goal' });
  const team = form.getByRole('spinbutton', { name: 'Team size' });
  const channel = form.getByRole('combobox', { name: 'Launch channel' });
  const savedForm = drafts(page).filter({ hasText: 'Launch questionnaire' });
  await goal.fill('Draft launch goal');
  await goal.evaluate((input: HTMLInputElement) => {
    const team =
      input.form!.querySelector<HTMLInputElement>('input[name=team]')!;
    input.addEventListener(
      'input',
      () => {
        team.value = '7';
      },
      { once: true },
    );
  });
  await goal.press('End');
  await goal.press('!');
  await expect(savedForm).toContainText('Launch goal: Draft launch goal!');
  await expect(savedForm).toContainText('Team size: 7');
  const first = (await client.view({})).session.pending.find(
    ({ tool }) => tool === 'form',
  );
  expect(first).toMatchObject({ key: 'launch', targets: [] });

  await form.evaluate((original: HTMLFormElement) => {
    const replacement = original.cloneNode(true) as HTMLFormElement;
    replacement.reset();
    const goal = original.querySelector<HTMLInputElement>('input[name=goal]')!;
    goal.value = 'Goal before replacement';
    goal.dispatchEvent(new Event('input', { bubbles: true }));
    original.replaceWith(replacement);
    const team =
      replacement.querySelector<HTMLInputElement>('input[name=team]')!;
    team.value = '9';
    team.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(goal).toHaveValue('Goal before replacement');
  await expect(team).toHaveValue('9');
  await expect(savedForm).toContainText('Launch goal: Goal before replacement');
  await expect(savedForm).toContainText('Team size: 9');
  expect(
    (await client.view({})).session.pending.find(({ key }) => key === 'launch'),
  ).toMatchObject({
    id: first?.id,
    data: { goal: 'Goal before replacement', team: '9' },
  });

  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const instructionStarted = Promise.withResolvers<void>();
  const releaseInstruction = Promise.withResolvers<void>();
  await page.route(`**${RPC_PATH}/setInstruction`, async (route) => {
    instructionStarted.resolve();
    await releaseInstruction.promise;
    await route.continue();
  });
  await page.route(`**${RPC_PATH}/saveDraft`, async (route) => {
    const input = route.request().postDataJSON() as Input<'saveDraft'>;
    if (
      input.key !== 'launch' ||
      (input.review.data as { team?: string })?.team !== '2'
    ) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    held.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  const receive = await humagent.wait(source);
  try {
    await team.fill('2');
    await held.promise;
    await goal.fill('Latest launch goal');
    await team.fill('8');
    await channel.selectOption('web');
    await form.evaluate((original) => {
      const extra = original.cloneNode(true) as HTMLFormElement;
      extra.setAttribute('data-humagent-form', 'follow-up');
      extra.setAttribute('aria-label', 'Follow-up questionnaire');
      original.after(extra);
      const goal = extra.querySelector<HTMLInputElement>('input[name=goal]')!;
      goal.value = 'Follow-up answer';
      goal.dispatchEvent(new Event('input', { bubbles: true }));

      const replacement = extra.cloneNode(true) as HTMLFormElement;
      extra.replaceWith(replacement);
      const answer =
        replacement.querySelector<HTMLInputElement>('input[name=goal]')!;
      answer.value = 'Replacement answer';
      answer.dispatchEvent(new Event('input', { bubbles: true }));
      replacement.setAttribute('data-humagent-form', 'replacement');
      replacement.setAttribute('aria-label', 'Replacement questionnaire');
      answer.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(
      drafts(page).filter({ hasText: 'Follow-up questionnaire' }),
    ).toHaveCount(0);
    await page.clock.install();
    await page
      .getByRole('textbox', { name: 'Instruction' })
      .fill('Use the latest answers.');
    await page.clock.runFor(300);
    await sendButton(page).click();
    await expect(sendButton(page)).toBeDisabled();
    await brief.getByRole('checkbox').uncheck();
    const pending = (await client.view({})).session.pending;
    expect(pending.find(({ tool }) => tool === 'form')).toMatchObject({
      id: first?.id,
      data: { goal: 'Goal before replacement', team: '2' },
    });
    expect(pending).toHaveLength(2);
    release.resolve();
    await instructionStarted.promise;
    expect((await client.view({})).session.pending).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'launch',
          data: { goal: 'Latest launch goal', team: '8', channel: 'web' },
        }),
        expect.objectContaining({ key: 'follow-up' }),
        expect.objectContaining({ key: 'replacement' }),
      ]),
    );
    await goal.fill('Answer during instruction write');
  } finally {
    release.resolve();
    releaseInstruction.resolve();
  }

  const received = await receive();
  if (!('receipt' in received)) throw new Error('Missing receipt');
  expect(received.feedback[0].instruction).toBe('Use the latest answers.');
  expect(received.feedback[0].reviews).toMatchObject([
    {
      id: first?.id,
      tool: 'form',
      targets: [],
      data: {
        goal: 'Answer during instruction write',
        team: '8',
        channel: 'web',
      },
      summary: {
        title: 'Launch questionnaire',
        items: [
          { label: 'Launch goal', value: 'Answer during instruction write' },
          { label: 'Team size', value: '8' },
          { label: 'Launch channel', value: 'Website' },
        ],
        comment: 'Use these answers to revise the launch page.',
      },
      context: { page: source, revision: first?.context.revision },
    },
    {
      tool: 'form',
      data: { goal: 'Follow-up answer' },
      summary: { title: 'Follow-up questionnaire' },
    },
    {
      tool: 'form',
      data: { goal: 'Replacement answer' },
      summary: { title: 'Replacement questionnaire' },
    },
  ]);
  await expect(drafts(page)).toHaveCount(1);
  await expect(brief.getByRole('checkbox')).not.toBeChecked();

  await humagent.stop();
  const resumed = await humagent
    .run('wait', source, '--no-open', '--no-wait')
    .result<OpenOnlyResult>();
  expect(resumed.session).toBe(opened.session);
  await page.goto(resumed.url);
  await humagent.ready();
  await openComposer(page);
  await expect(brief).toBeVisible();

  await form.evaluate((node) =>
    node.setAttribute('data-humagent-form', 'submit:launch'),
  );
  await goal.fill('Before deleting');
  await channel.selectOption('web');
  await expect(savedForm).toContainText('Launch channel: Website');
  const remove = savedForm.getByRole('button', { name: /Delete review/ });
  await page.route(
    `**${RPC_PATH}/removeDraft`,
    (route) =>
      route.fulfill({
        status: 400,
        json: { error: 'INVALID_INPUT', message: 'Keep the form.' },
      }),
    { times: 1 },
  );
  await remove.click();
  await expect(page.getByRole('alert')).toHaveText(/Keep the form/);
  await expect(goal).toHaveValue('Before deleting');
  await expect(savedForm).toBeVisible();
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
  await remove.click();
  await deleting.promise;
  try {
    await goal.fill('Typed while deleting');
  } finally {
    allowDelete.resolve();
  }
  await expect(savedForm).toHaveCount(0);
  await expect(goal).toHaveValue('');
  await expect(channel).toHaveValue('email');
  await expect(statusForForm(form)).toBeHidden();
  expect(
    (await client.view({})).session.pending.map(({ key }) => key),
  ).not.toContain('submit:launch');
});

test('invalid and refused page form answers block Send until an explicit retry succeeds', async ({
  page,
  humagent,
}) => {
  const opened = await formsDemo(page, humagent);
  await openComposer(page);
  const { client } = ownerClient(opened);
  const receive = await humagent.wait(opened.source.value);
  const form = formOnPage(page);
  const goal = form.getByRole('textbox', { name: 'Launch goal' });
  const team = form.getByRole('spinbutton', { name: 'Team size' });
  const status = form.getByRole('status');
  const error = page
    .getByRole('region', { name: 'Feedback composer' })
    .getByRole('alert');
  await goal.fill('Earlier answer');
  await expect(drafts(page)).toContainText(['Earlier answer']);
  let sends = 0;
  page.on('request', (request) => {
    if (request.url().endsWith(RPC_PATH + '/send')) sends++;
  });

  await team.fill('0');
  await expect(status).toContainText('Team size');
  await sendButton(page).click();
  await expect(error).toHaveText('Resolve the form error before sending.');
  expect(sends).toBe(0);
  await expect(drafts(page)).toContainText(['Earlier answer']);

  await page.route(
    `**${RPC_PATH}/saveDraft`,
    (route) =>
      route.fulfill({
        status: 400,
        json: { error: 'INVALID_INPUT', message: 'The save was rejected.' },
      }),
    { times: 1 },
  );
  await team.fill('3');
  await expect(status).toContainText('The save was rejected.');
  await sendButton(page).click();
  await expect(error).toHaveText('Resolve the form error before sending.');
  expect(sends).toBe(0);
  expect((await client.view({})).session.pending[0].data).toMatchObject({
    team: '',
  });

  await form.evaluate((el) => el.replaceWith(el.cloneNode(true)));
  await toggle(page).click();
  await form.getByRole('button', { name: 'Save answers' }).click();
  await openComposer(page);
  await expect(status).toBeHidden();
  await expect(drafts(page)).toContainText(['Team size: 3']);
  await form.evaluate((el: HTMLFormElement) => el.reset());
  await expect(goal).toHaveValue('');
  await expect(status).toContainText('Launch goal');
  await sendButton(page).click();
  await expect(error).toHaveText('Resolve the form error before sending.');
  expect(sends).toBe(0);
  await expect(drafts(page)).toContainText(['Team size: 3']);

  await form.evaluate((el) => el.setAttribute('data-humagent-form', ''));
  await goal.fill('Answer without a key');
  await expect(status).toContainText('The form needs a key.');
  await sendButton(page).click();
  await expect(sendButton(page)).toBeEnabled();
  await expect(error).toHaveText('Resolve the form error before sending.');
  expect(sends).toBe(0);

  await form.evaluate((el) => {
    const extra = el.cloneNode(true) as HTMLFormElement;
    extra.setAttribute('aria-label', 'Second questionnaire');
    extra.querySelector('[data-humagent-form-status]')?.remove();
    el.after(extra);
  });
  const second = page.getByRole('form', { name: 'Second questionnaire' });
  await second
    .getByRole('textbox', { name: 'Launch goal' })
    .fill('Second answer');
  await expect(
    page.getByText('The form needs a key.', { exact: true }),
  ).toHaveCount(1);
  await expect(form.getByRole('status')).toHaveText('The form needs a key.');

  await goal.evaluate((input: HTMLInputElement) => {
    const form = input.form!;
    form.setAttribute('data-humagent-form', 'temporary');
    input.value = 'Temporary answer';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.setAttribute('data-humagent-form', 'launch');
    input.value = 'Answer after reset';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(status).toBeHidden();
  await expect(drafts(page)).toContainText(['Answer after reset']);
  await expect(drafts(page)).toHaveCount(1);
  await sendButton(page).click();
  await expect(error).toHaveText('Resolve the form error before sending.');
  expect(sends).toBe(0);

  await second.evaluate((el) =>
    el.setAttribute('data-humagent-form', 'second'),
  );
  await toggle(page).click();
  await second.getByRole('button', { name: 'Save answers' }).click();
  await openComposer(page);
  await expect(second.getByRole('status')).toBeHidden();
  await expect(drafts(page)).toContainText([
    'Answer after reset',
    'Second answer',
  ]);
  await second.getByRole('textbox', { name: 'Launch goal' }).fill('');
  await expect(second.getByRole('status')).toContainText('Launch goal');
  await second.evaluate((form) => form.remove());
  await sendButton(page).click();
  const received = await receive();
  if (!('receipt' in received)) throw new Error('Missing receipt');
  expect(received.feedback[0].reviews).toMatchObject([
    { tool: 'form', data: { goal: 'Answer after reset', team: '' } },
    { tool: 'form', data: { goal: 'Second answer', team: '' } },
  ]);
  expect(sends).toBe(1);
});

test('a normal copy of the demo restores named answers across source revisions', async ({
  page,
  humagent,
}) => {
  const directory = fixture('source');
  try {
    fs.cpSync(new URL('../../dist/examples/', import.meta.url), directory, {
      recursive: true,
    });
    const source = path.join(directory, 'index.html');
    const html = withQuestionnaire(fs.readFileSync(source, 'utf8'))
      .replace(
        'aria-label="Launch questionnaire"',
        'id="questions" aria-label="Launch questionnaire"',
      )
      .replace(
        '<button type="submit">Save answers',
        `
        <fieldset><legend>Delivery</legend>
          <label><input type="radio" name="delivery" value="p" checked>Pickup</label>
          <label><input type="radio" name="delivery" value="d">Delivery</label>
        </fieldset>
        <fieldset><legend>Formats</legend>
          <label><input type="checkbox" name="format" value="a" checked>Audio</label>
          <label><input type="checkbox" name="format" value="v">Video</label>
        </fieldset>
        <label><input type="checkbox" name="notify" checked>Notify me</label>
        <label>Regions <select multiple name="regions">
          <option value="eu" selected>Europe</option>
          <option value="ap" selected>Asia Pacific</option>
          <option value="memo">Other</option>
        </select></label>
        <label>Region note <input name="regions" value="memo"></label>
        <label>Primary markets <select multiple name="markets">
          <option value="a" selected>Market A</option><option value="b" selected>Market B</option>
        </select></label>
        <label>Secondary markets <select multiple name="markets">
          <option value="a" selected>Market A</option><option value="c" selected>Market C</option>
        </select></label>
        <label>Primary topics <select multiple name="topics">
          <option value="gone" selected>Old topic</option><option value="keep" selected>Current topic</option>
        </select></label>
        <label>Secondary topics <select multiple name="topics">
          <option value="gone">Old topic</option><option value="other" selected>Other topic</option>
        </select></label>
        <textarea name="details">First</textarea>
        <input name="details" value="Second">
        <input name="closest" value="Closest answer">
        <input name="matches" value="Initial match">
        <input name="contains" value="Contains answer">
        <input name="elements" value="Elements answer">
        <input type="password" name="password" value="stay-private">
        <input type="hidden" name="token" value="stay-private">
        <input type="file" name="attachment">
        <fieldset disabled><input name="disabled" value="stay-private"></fieldset>
        <button type="submit">Save answers`,
      )
      .replace(
        '</form>',
        '</form><input form="questions" name="external" value="Outside">',
      );
    fs.writeFileSync(source, html);
    const opened = await humagent
      .run('wait', source, '--no-open', '--no-wait')
      .result<OpenOnlyResult>();
    await page.goto(opened.url);
    await humagent.ready();
    await openComposer(page);

    const goal = formOnPage(page).getByRole('textbox', { name: 'Launch goal' });
    const matches = formOnPage(page).locator('input[name=matches]');
    await goal.fill('Copy session answer');
    await expect(drafts(page)).toContainText(['Delivery: Pickup']);
    await matches.evaluate((input: HTMLInputElement) => {
      input.value = 'Changed match';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(drafts(page)).toContainText(['matches: Changed match']);
    const external = page.locator('input[form=questions][name=external]');
    await external.fill('Saved outside answer');
    await expect(drafts(page)).toContainText([
      'external: Saved outside answer',
    ]);
    await external.evaluate((input: HTMLInputElement) => {
      const replacement = input.cloneNode() as HTMLInputElement;
      replacement.value = '';
      input.replaceWith(replacement);
    });
    await expect(external).toHaveValue('Saved outside answer');
    const { client } = ownerClient(opened);
    const pending = (await client.view({})).session.pending;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      tool: 'form',
      key: 'launch',
      targets: [],
    });
    expect(pending[0].data).toEqual({
      goal: 'Copy session answer',
      channel: 'email',
      team: '',
      delivery: 'p',
      format: ['a'],
      notify: true,
      regions: ['eu', 'ap', 'memo'],
      markets: ['a', 'b', 'a', 'c'],
      topics: ['gone', 'keep', 'other'],
      details: ['First', 'Second'],
      closest: 'Closest answer',
      matches: 'Changed match',
      contains: 'Contains answer',
      elements: 'Elements answer',
      external: 'Saved outside answer',
    });
    expect(pending[0].summary.items).toEqual(
      expect.arrayContaining([
        { label: 'Launch channel', value: 'Email newsletter' },
        { label: 'Formats', value: 'Audio' },
        { label: 'regions', value: 'Europe, Asia Pacific, memo' },
      ]),
    );
    expect(pending[0].local).toEqual({
      formPartitions: { markets: [2, 2], topics: [2, 1] },
    });
    const { tool, summary, context, data } = pending[0];
    await client.saveDraft({
      key: 'launch',
      review: { tool, targets: [], changes: [], summary, context, data },
    });
    expect((await client.view({})).session.pending[0].local).toBeUndefined();
    fs.writeFileSync(
      source,
      html
        .replace(
          '<input name="goal" required',
          '<input name="goal" value="New HTML default" required',
        )
        .replace('value="p" checked', 'value="p"')
        .replace('value="d"', 'value="d" checked')
        .replace('value="a" checked', 'value="a"')
        .replace('name="notify" checked', 'name="notify"')
        .replace('value="ap" selected', 'value="ap"')
        .replace('name="regions" value="memo"', 'name="regions" value=""')
        .replace(
          '<option value="a" selected>Market A</option><option value="b" selected>Market B</option>',
          '<option value="b">Market B</option>',
        )
        .replace('<option value="gone" selected>Old topic</option>', '')
        .replace('value="keep" selected', 'value="keep"')
        .replace('value="other" selected', 'value="other"')
        .replace(
          '<textarea name="details">First</textarea>',
          '<textarea name="details">Edited default</textarea>',
        )
        .replace(
          '<input name="elements" value="Elements answer">',
          '<label>Reviewer <input name="reviewer"></label>',
        ),
    );
    const connected = Promise.withResolvers<void>();
    await page.routeWebSocket(`**${LIVE_PATH}`, (socket) => {
      const server = socket.connectToServer();
      server.onMessage(async (message) => {
        await connected.promise;
        socket.send(message);
      });
    });
    const changedForm = formOnPage(page);
    const reviewer = changedForm.getByRole('textbox', { name: 'Reviewer' });
    try {
      await page.reload();
      await expect(feedbackComposer(page)).toHaveAttribute(
        'data-connection',
        'connecting',
      );
      await expect(goal).toHaveValue('New HTML default');
      await reviewer.fill('Answer before connecting');
      await expect(changedForm.getByRole('status')).toHaveText(
        'Reconnect before trying again.',
      );
    } finally {
      connected.resolve();
    }
    await humagent.ready();
    await openComposer(page);
    await expect(reviewer).toHaveValue('Answer before connecting');
    await expect(goal).toHaveValue('Copy session answer');
    await expect(matches).toHaveValue('Changed match');
    await expect(
      changedForm.getByRole('radio', { name: 'Pickup' }),
    ).toBeChecked();
    await expect(
      changedForm.getByRole('checkbox', { name: 'Audio' }),
    ).toBeChecked();
    await expect(
      changedForm.getByRole('checkbox', { name: 'Notify me' }),
    ).toBeChecked();
    await expect(
      changedForm.getByRole('listbox', { name: 'Regions' }),
    ).toHaveValues(['eu', 'ap']);
    await expect(
      changedForm.getByRole('textbox', { name: 'Region note' }),
    ).toHaveValue('memo');
    await expect(
      changedForm.getByRole('listbox', { name: 'Primary markets' }),
    ).toHaveValues(['b']);
    const secondary = changedForm.getByRole('listbox', {
      name: 'Secondary markets',
    });
    await expect(secondary).toHaveValues(['a', 'c']);
    await expect(
      changedForm.getByRole('listbox', { name: 'Primary topics' }),
    ).toHaveValues(['keep']);
    await expect(
      changedForm.getByRole('listbox', { name: 'Secondary topics' }),
    ).toHaveValues(['other']);
    // Options that the app loads later keep the app's choice, not the old answer.
    await changedForm.evaluate((form) => {
      form.setAttribute('data-app-status', 'ready');
      const select = form.querySelectorAll('select[name=markets]')[1]!;
      select.replaceChildren(
        ...['a', 'c', 'd'].map(
          (value) => new Option(`Market ${value}`, value, false, value === 'd'),
        ),
      );
    });
    await expect(secondary).toHaveValues(['d']);
    // A later control change does not blank a select whose saved value is gone.
    const channel = changedForm.getByRole('combobox', {
      name: 'Launch channel',
    });
    await expect(channel).toHaveValue('email');
    await changedForm.evaluate((form) =>
      form.querySelector('select[name=channel] option[value=email]')!.remove(),
    );
    await expect(channel).toHaveValue('web');
    await changedForm.evaluate((form) => {
      const closest = form.querySelector('input[name=closest]')!;
      closest.toggleAttribute('disabled', true);
      closest.toggleAttribute('disabled', false);
    });
    await expect(channel).toHaveValue('web');
    await expect(changedForm.locator('textarea[name=details]')).toHaveValue(
      'First',
    );
    await expect(changedForm.locator('input[name=details]')).toHaveValue(
      'Second',
    );
    await reviewer.fill('New reviewer');
    await expect(drafts(page)).toContainText(['Reviewer: New reviewer']);
    const [updated, ...others] = (await client.view({})).session.pending;
    expect(others).toEqual([]);
    expect(updated.id).toBe(pending[0].id);
    expect(updated.context.page).toBe(pending[0].context.page);
    expect(updated.context.revision).not.toBe(pending[0].context.revision);
    expect(updated.data).toEqual({
      goal: 'Copy session answer',
      channel: 'web',
      team: '',
      delivery: 'p',
      format: ['a'],
      notify: true,
      regions: ['eu', 'ap', 'memo'],
      markets: ['b', 'd'],
      topics: ['keep', 'other'],
      details: ['First', 'Second'],
      closest: 'Closest answer',
      matches: 'Changed match',
      contains: 'Contains answer',
      reviewer: 'New reviewer',
      external: 'Saved outside answer',
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a native reset before the first snapshot keeps the reset answers', async ({
  page,
  humagent,
}) => {
  await formsDemo(page, humagent);
  await openComposer(page);
  const form = formOnPage(page);
  const goal = form.getByRole('textbox', { name: 'Launch goal' });
  const team = form.getByRole('spinbutton', { name: 'Team size' });
  await goal.fill('Saved goal');
  await team.fill('7');
  await expect(drafts(page)).toContainText(['Team size: 7']);

  const connect = Promise.withResolvers<void>();
  await page.routeWebSocket(`**${LIVE_PATH}`, (socket) => {
    const server = socket.connectToServer();
    server.onMessage(async (message) => {
      await connect.promise;
      socket.send(message);
    });
  });
  try {
    await page.reload();
    await openComposer(page);
    await expect(page.getByText('Connecting…', { exact: true })).toBeVisible();
    await form.evaluate((el: HTMLFormElement) => {
      el.querySelector<HTMLInputElement>('input[name=goal]')!.value =
        'Set by app';
      el.reset();
    });
    await expect(form.getByRole('status')).toContainText('Launch goal');
  } finally {
    connect.resolve();
  }
  await humagent.ready();
  await openComposer(page);
  await expect(goal).toHaveValue('');
  await expect(team).toHaveValue('');
  await expect(drafts(page)).toContainText(['Team size: 7']);
});
