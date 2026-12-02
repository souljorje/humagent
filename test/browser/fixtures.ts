import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, type Page, test as base } from '@playwright/test';
import { build } from 'vite';

import type { OpenOnlyResult, WaitResult } from '../../src/protocol';
import { fixture } from '../fixtures';

const cli = fileURLToPath(new URL('../../dist/node/cli.js', import.meta.url));

function launch(home: string, args: string[]) {
  const child = spawn(
    process.execPath,
    [cli, ...args, '--home', home, '--json'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HUMAGENT_PORT: '0' },
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  // The fixture can close a running command before the test reads its result.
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
    command.exit.then(
      () => commands.delete(command),
      () => commands.delete(command),
    );
    return command;
  };
  return {
    run,
    ready: () =>
      expect(feedbackComposer(page)).toHaveAttribute(
        'data-connection',
        'connected',
      ),
    async demo() {
      const result = await run('demo', '--no-open').result<OpenOnlyResult>();
      await page.goto(result.url);
      await this.ready();
      return result;
    },
    async wait(source: string, ...flags: string[]) {
      const command = run('wait', source, '--no-open', ...flags);
      await expect.poll(command.stderr).toMatch(/wait|open/i);
      return () => command.result<WaitResult>();
    },
    async stop() {
      await run('stop').result<{ stopped: true }>();
    },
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

export type Humagent = ReturnType<typeof harness>;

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
      try {
        await humagent.close();
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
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

export const feedbackComposer = (page: Page) =>
  page.getByRole('region', { name: 'Feedback composer' });
export const toggle = (page: Page) =>
  feedbackComposer(page).getByRole('button', { name: 'Give feedback' });

export async function openComposer(page: Page) {
  if ((await toggle(page).getAttribute('aria-expanded')) === 'false')
    await toggle(page).click();
}

export const markerFor = (page: Page, text: string) =>
  page.locator('.marker[aria-description*=' + JSON.stringify(text) + ']');

/** The built client script that tests replace with the plugin fixture. */
export const clientPattern = '**/__humagent/assets/main-*.js';

/** Build the client with the example plugins (`plugin-fixture.ts`), which only tests load. */
export async function buildPluginFixture() {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    resolve: {
      alias: { '@': fileURLToPath(new URL('../../src', import.meta.url)) },
    },
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL('./plugin-fixture.ts', import.meta.url)),
        formats: ['es'],
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const module = outputs
    .flatMap((item) => ('output' in item ? item.output : []))
    .find((item) => item.type === 'chunk');
  if (!module) throw new Error('Missing fixture module');
  return module.code;
}
