import { fileURLToPath } from 'node:url';

import type { Target } from '@humagent/contracts/schemas';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

type Targets = typeof import('../../apps/workspace/src/page/targets');

const PAGE = `
  <p id="a" data-k="a">A</p>
  <div id="s"><p data-k="b">B</p><p data-k="c">C</p></div>
  <div id="d"><p data-k="d1">D</p><p>X</p><p data-k="d3">D</p></div>
  <b id="t">T</b><b id="t">T</b>`;

/** Each row: the element found, the target, and an equal page revision. */
const CASES: [string | null, Target, boolean?][] = [
  // The ID comes first. A different text falls back to the selector.
  ['a', { id: 'a', selector: '#s > p', text: 'A' }],
  ['c', { id: 'a', selector: '#s > p:nth-of-type(2)', text: 'C' }],
  ['b', { selector: '#s > p:nth-of-type(1)', text: 'B' }],
  // Then the selector without its positional parts.
  ['c', { selector: '#s > p:nth-of-type(5)', text: 'C' }],
  // Then the position, only with an equal revision.
  ['d1', { selector: '#d > p:nth-of-type(-n+2)', text: 'D' }, true],
  [null, { selector: '#d > p:nth-of-type(-n+2)', text: 'D' }],
  // Several equal candidates never resolve.
  [null, { selector: '#d > p:nth-of-type(9)', text: 'D' }, true],
  [null, { id: 't', text: 'T' }, true],
];

let script: string;

test.beforeAll(async () => {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    resolve: {
      alias: {
        '#workspace': fileURLToPath(
          new URL('../../apps/workspace/src', import.meta.url),
        ),
      },
    },
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(
          new URL('../../apps/workspace/src/page/targets.ts', import.meta.url),
        ),
        formats: ['iife'],
        name: 'targets',
      },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((item) =>
    'output' in item ? item.output : [],
  );
  const chunk = outputs.find((item) => item.type === 'chunk');
  if (!chunk) throw new Error('Missing targets bundle');
  script = chunk.code;
});

test('a target resolves by ID, then selector, then selector without positions, then position', async ({
  page,
}) => {
  await page.setContent(PAGE);
  await page.addScriptTag({ content: script });
  for (const [expected, target, equalRevision = false] of CASES) {
    const found = await page.evaluate(
      ([target, equalRevision]) => {
        const { findTarget } = (globalThis as unknown as { targets: Targets })
          .targets;
        return (
          findTarget(target, equalRevision)?.getAttribute('data-k') ?? null
        );
      },
      [target, equalRevision] as const,
    );
    expect(found, JSON.stringify(target)).toBe(expected);
  }
});
