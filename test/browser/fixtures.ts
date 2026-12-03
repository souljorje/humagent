import { spawn } from 'node:child_process';
import fs from 'node:fs';

import { expect, type Page, test as base } from '@playwright/test';

import type { OpenOnlyResult, WaitResult } from '../../src/protocol/contracts';
import { cli, fixture } from '../fixtures';

/** Run the built CLI and keep its output. */
function launch(home: string, args: string[]) {
  const child = spawn(
    process.execPath,
    [cli, ...args, '--home', home, '--json'],
    { env: { ...process.env, HUMAGENT_PORT: '0' } },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  exit.catch(() => {});
  return {
    child,
    exit,
    stderr: () => stderr,
    async result<T>() {
      expect(await exit, stdout + stderr).toBe(0);
      return JSON.parse(stdout) as T;
    },
  };
}

function harness(page: Page, home: string) {
  const commands = new Set<ReturnType<typeof launch>>();
  const run = (...args: string[]) => {
    const command = launch(home, args);
    commands.add(command);
    command.exit.finally(() => commands.delete(command)).catch(() => {});
    return command;
  };
  const ready = () =>
    expect(composer(page)).toHaveAttribute('data-connection', 'connected');
  return {
    run,
    ready,
    /** Open a session in the page. `change` edits the source first. */
    async open(args: string[], change?: (file: string) => void) {
      const result = await run(...args, '--no-open').result<OpenOnlyResult>();
      change?.(result.source.value);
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
        await Promise.allSettled([...commands].map(({ exit }) => exit));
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

export const markers = (page: Page) =>
  page.locator('[data-humagent-ui] .marker');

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
