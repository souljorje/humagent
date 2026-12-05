import fs from 'node:fs';

import type { OpenOnlyResult, WaitResult } from '@humagent/contracts/agent';
import { expect, type Page, test as base } from '@playwright/test';

import { cliRunner, fixture } from '../fixtures';

function harness(page: Page, home: string) {
  const { launch } = cliRunner(home, process.execPath);
  const commands = new Set<ReturnType<typeof launch>>();
  const run = (...args: string[]) => {
    const command = launch([...args, '--json']);
    commands.add(command);
    command.finally(() => commands.delete(command)).catch(() => {});
    let stderr = '';
    command.child.stderr!.on('data', (chunk) => (stderr += chunk));
    return {
      stderr: () => stderr,
      async result<T>() {
        return JSON.parse((await command).stdout) as T;
      },
    };
  };
  const ready = () =>
    expect(composer(page)).toHaveAttribute('data-connection', 'connected');
  return {
    run,
    ready,
    /** Open the artifact in the browser. */
    async open(args: string[], beforeOpen?: (source: string) => void) {
      const result = await run(...args, '--no-open').result<OpenOnlyResult>();
      beforeOpen?.(result.source.value);
      await page.goto(result.url);
      await ready();
      return result;
    },
    /** Start a waiting agent. Call the result to get its delivery. */
    async wait(source: string, ...flags: string[]) {
      const command = run('wait', source, '--no-open', ...flags);
      await expect.poll(command.stderr).toMatch(/wait|open/i);
      return () => command.result<WaitResult>();
    },
    stop: () => run('stop').result(),
    async close() {
      try {
        await this.stop();
      } finally {
        for (const { child } of commands) child.kill();
        await Promise.allSettled(commands);
      }
    },
  };
}

export const test = base.extend<{
  humagent: ReturnType<typeof harness>;
  pageErrors: void;
}>({
  humagent: async ({ page }, use) => {
    const home = fixture('browser');
    const humagent = harness(page, home);
    try {
      await use(humagent);
    } finally {
      await humagent
        .close()
        .finally(() => fs.rmSync(home, { recursive: true, force: true }));
    }
  },
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await use();
      expect.soft(errors, 'Unhandled browser errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export const composer = (page: Page) =>
  page.getByRole('region', { name: 'Feedback composer' });

export async function openComposer(page: Page) {
  const toggle = composer(page).getByRole('button', { name: 'Give feedback' });
  if ((await toggle.getAttribute('aria-expanded')) === 'false')
    await toggle.click();
}

export const draftRow = (page: Page, text: string) =>
  composer(page).getByRole('listitem').filter({ hasText: text });

export const sendButton = (page: Page) =>
  composer(page).getByRole('button', { name: 'Send', exact: true });

/** Click an element and save a comment on it. Shift-click adds the others. */
export async function comment(
  page: Page,
  text: string,
  ...selectors: string[]
) {
  await openComposer(page);
  const [first, ...others] = selectors;
  await page.locator(first!).click();
  for (const selector of others)
    await page.locator(selector).click({ modifiers: ['Shift'] });
  const field = page
    .getByRole('dialog')
    .getByRole('textbox', { name: 'Comment' });
  await field.fill(text);
  await field.press('Enter');
  await expect(draftRow(page, text)).toBeVisible();
}
