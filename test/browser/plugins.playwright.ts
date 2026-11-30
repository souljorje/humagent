import { expect, test } from './fixtures';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';

const clientPattern = '**/__humagent/assets/main-*.js';
const fixtureUrl = 'http://humagent.test/fixture.js';

type Fixture = typeof import('./plugin-fixture');

let script: string;

test.beforeAll(async () => {
  const result = await build({
    configFile: false,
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
  script = module.code;
});

test('plain and factory plugins register on each document and own their custom view and undo', async ({
  page,
  humagent,
}) => {
  await page.addInitScript(() => {
    const observed = document.createElement('meta');
    observed.name = 'copy-notes-mounts';
    const mounts: unknown[] = [];
    document.addEventListener('copy-notes-ready', (event) => {
      mounts.push((event as CustomEvent<unknown>).detail);
      observed.content = JSON.stringify(mounts);
      if (!observed.isConnected) document.head.append(observed);
    });
  });
  await page.route(clientPattern, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: script }),
  );
  await humagent.demo();
  const toolbar = page.getByRole('toolbar');
  await expect(toolbar.getByRole('button')).toHaveText([
    'Copy notes',
    'Change title',
  ]);
  const mounted = page.locator('meta[name="copy-notes-mounts"]');
  const expectedMounts = JSON.stringify([
    {
      label: 'Tone',
      initial: 'Direct',
      acceptsText: true,
      acceptsNumber: false,
    },
  ]);
  await expect(mounted).toHaveAttribute('content', expectedMounts);

  await toolbar.getByRole('button', { name: 'Copy notes' }).click();
  await page.locator('#controls-title').click();
  await page
    .getByRole('textbox', { name: 'Copy notes' })
    .fill('Use a direct tone.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.drafts li')).toHaveCount(1);

  await toolbar.getByRole('button', { name: 'Change title' }).click();
  const headline = page.locator('#headline');
  await headline.click();
  const panel = page.getByRole('dialog', { name: 'Change title' });
  await expect(
    panel.getByRole('textbox', { name: 'Review comment' }),
  ).toBeHidden();
  const title = '<b>Plain title</b>';
  await panel.getByRole('textbox', { name: 'Title' }).fill(title);
  await panel.getByRole('button', { name: 'Save title' }).click();
  await expect(headline).toHaveAttribute('title', title);
  const titleDraft = page.locator('.drafts li').filter({ hasText: title });
  const summary = 'Title revision Page title: null → ' + title;
  await expect(titleDraft).toContainText(summary);
  await page.getByRole('button', { name: /Draft .*Title revision/ }).click();
  await expect(panel).toContainText(summary);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(mounted).toHaveAttribute('content', expectedMounts);
  await page.reload();
  await humagent.ready();
  await expect(mounted).toHaveAttribute('content', expectedMounts);
  await expect(headline).toHaveAttribute('title', title);
  await page
    .locator('.drafts li')
    .filter({ hasText: title })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(headline).not.toHaveAttribute('title');
});

test('built-in DOM changes apply data, preserve source writes, and resolve anchors', async ({
  page,
}) => {
  await page.route('http://humagent.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><body><main></main></body>',
    }),
  );
  await page.route(fixtureUrl, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: script }),
  );
  await page.goto('http://humagent.test/');
  const changes = await page.evaluate(async (url) => {
    const {
      pluginApi: api,
      applyPreviews,
      undoPreviews,
    }: Fixture = await import(url);
    const main = document.querySelector('main')!;
    const element = document.createElement('p');
    const original = document.createTextNode('Original');
    const sibling = document.createElement('strong');
    sibling.textContent = 'Other run';
    element.append(original, sibling);
    main.append(element);
    element.style.setProperty('color', 'green', 'important');
    const context = {
      element,
      target: {},
      textNode: original,
      textNodeIndex: 0,
    };
    const markup = '<img src=x onerror="window.changed = 1">';
    const text = {
      order: 2,
      type: api.textChange,
      context: { ...context, value: markup },
    };
    const color = {
      order: 1,
      type: api.styleChange,
      context: { ...context, value: { color: 'red', 'font-weight': '700' } },
    };
    const later = {
      order: 3,
      type: api.styleChange,
      context: { ...context, value: { color: 'blue' } },
    };
    let undo = applyPreviews([later, text, color]);
    const active = [
      original.data,
      element.style.color,
      element.style.fontWeight,
      sibling.textContent,
      element.children.length,
    ];
    undoPreviews(undo);
    undo = applyPreviews([text, color]);
    const previous = [element.style.color, original.data];
    element.style.fontWeight = '500';
    original.data = 'Source text';
    undoPreviews(undo);
    const restored = [
      original.data,
      element.style.color,
      element.style.getPropertyPriority('color'),
      element.style.fontWeight,
    ];
    const expanded = applyPreviews([
      { ...color, context: { ...context, value: { margin: '4px' } } },
      { ...later, context: { ...context, value: { 'margin-left': '8px' } } },
    ]);
    const shorthand = [element.style.marginTop, element.style.marginLeft];
    undoPreviews(expanded);
    const margin = element.style.margin;
    const reasserted = applyPreviews([later]);
    element.setAttribute('style', element.getAttribute('style')!);
    undoPreviews(reasserted);
    const sourceColor = element.style.color;
    element.style.cssText = 'color: red;';
    const revised = applyPreviews([later]);
    element.style.cssText = 'color: blue; font-weight: 500;';
    undoPreviews(revised);
    const replacedStyles = [element.style.color, element.style.fontWeight];
    element.style.color = 'red';
    const adjacent = applyPreviews([color, later]);
    element.style.fontWeight = '600';
    undoPreviews(adjacent);
    const adjacentStyles = [element.style.color, element.style.fontWeight];

    const title = { name: 'title', value: markup };
    const attrUndo = api.attributeChange.apply(
      { ...context, value: title },
      new Set(['attribute:title']),
    );
    const attribute = [
      element.getAttribute('title'),
      element.getAttribute('name'),
    ];
    element.title = 'Source title';
    attrUndo();

    const removeUndo = api.removeChange.apply(
      { ...context, value: true },
      new Set(['attribute:hidden', 'style:display']),
    );
    const removed = [
      element.hidden,
      element.isConnected,
      getComputedStyle(element).display,
    ];
    removeUndo();
    const adopted = api.textChange.apply(
      { ...context, value: 'Adopted text' },
      new Set(['text:0']),
    );
    original.data = 'Adopted text';
    adopted();

    const html =
      '<b class="x" onclick="window.changed = 1">Safe</b><script>window.changed = 1</script><img src=x><svg onload="window.changed = 1"></svg><iframe srcdoc="<script>window.changed = 1</script>"></iframe>';
    const native = element.setHTML;
    let nativeCalls = 0;
    Object.defineProperty(element, 'setHTML', {
      configurable: true,
      value(this: Element, html: string) {
        nativeCalls++;
        native.call(this, html);
      },
    });
    const undoNative = api.htmlChange.apply(
      { ...context, value: html },
      new Set(['children']),
    );
    const nativeHTML = element.innerHTML;
    element.setAttribute('aria-label', 'Source label');
    await Promise.resolve();
    undoNative();
    const restoredNodes =
      element.firstChild === original && element.lastChild === sibling;
    Object.defineProperty(element, 'setHTML', { value: undefined });
    const htmlPreview = {
      order: 1,
      type: api.htmlChange,
      context: { ...context, value: '<b>Preview HTML</b>' },
    };
    const renderedHTML = applyPreviews([htmlPreview, later]);
    const htmlWithColor = [element.innerHTML, element.style.color];
    undoPreviews(renderedHTML);
    const htmlAndColorRestored = [
      element.firstChild === original && element.lastChild === sibling,
      element.style.color,
    ];
    const laterText = applyPreviews([htmlPreview, text]);
    const textWins = [element.textContent, element.firstChild === original];
    undoPreviews(laterText);
    const laterHTML = applyPreviews([{ ...htmlPreview, order: 3 }, text]);
    const htmlWins = element.innerHTML;
    undoPreviews(laterHTML);
    const textRestored = original.data;

    const nestedText = {
      ...text,
      context: {
        ...text.context,
        element: sibling,
        textNode: sibling.firstChild as Text,
      },
    };
    const laterNestedText = applyPreviews([htmlPreview, nestedText]);
    const nestedTextWins = [sibling.isConnected, sibling.textContent];
    undoPreviews(laterNestedText);

    const updatedDescendant = applyPreviews([htmlPreview]);
    element.firstElementChild!.setAttribute('aria-label', 'Source child');
    undoPreviews(updatedDescendant);
    const sourceDescendant = element.innerHTML;
    element.replaceChildren(original, sibling);

    const undoFallback = api.htmlChange.apply(
      { ...context, value: html },
      new Set(['children']),
    );
    const fallbackHTML = element.innerHTML;
    element.append(document.createTextNode(' source update'));
    undoFallback();

    return {
      active,
      previous,
      restored,
      shorthand,
      margin,
      sourceColor,
      replacedStyles,
      adjacentStyles,
      attribute,
      sourceTitle: element.title,
      removed,
      shown: !element.hidden,
      adopted: original.data,
      blocked: [
        api.styleChange.validate({ background: 'url(/draft)' }),
        api.styleChange.validate({ background: 'u\\72l(/draft)' }),
        api.styleChange.validate({ background: 'var(--image)' }),
        api.attributeChange.validate({ name: 'onclick', value: markup }),
        api.attributeChange.validate({
          name: 'href',
          value: 'javascript:window.changed=1',
        }),
      ],
      nativeCalls,
      nativeHTML,
      fallbackHTML,
      restoredNodes,
      sourceLabel: element.getAttribute('aria-label'),
      htmlWithColor,
      htmlAndColorRestored,
      textWins,
      htmlWins,
      textRestored,
      nestedTextWins,
      sourceDescendant,
      sourceHTML: element.innerHTML,
      scriptRan: (window as Window & { changed?: number }).changed ?? 0,
    };
  }, fixtureUrl);
  const markup = '<img src=x onerror="window.changed = 1">';
  expect(changes).toEqual({
    active: [markup, 'blue', '700', 'Other run', 1],
    previous: ['red', markup],
    restored: ['Source text', 'green', 'important', '500'],
    shorthand: ['4px', '8px'],
    margin: '',
    sourceColor: 'blue',
    replacedStyles: ['blue', '500'],
    adjacentStyles: ['red', '600'],
    attribute: [markup, null],
    sourceTitle: 'Source title',
    removed: [true, true, 'none'],
    shown: true,
    adopted: 'Adopted text',
    blocked: [false, false, false, false, false],
    nativeCalls: 1,
    nativeHTML: '<b>Safe</b>',
    fallbackHTML: '<b>Safe</b>',
    restoredNodes: true,
    sourceLabel: 'Source label',
    htmlWithColor: ['<b>Preview HTML</b>', 'blue'],
    htmlAndColorRestored: [true, 'red'],
    textWins: [markup + 'Other run', true],
    htmlWins: '<b>Preview HTML</b>',
    textRestored: 'Adopted text',
    nestedTextWins: [true, markup],
    sourceDescendant: '<b aria-label="Source child">Preview HTML</b>',
    sourceHTML: '<b>Safe</b> source update',
    scriptRan: 0,
  });
  const anchors = await page.evaluate(async (url) => {
    const {
      anchorFromRange,
      anchorOffsets,
      resolveAnchor,
      textRuns,
      findTarget,
      resolveTextNode,
    }: Fixture = await import(url);
    const paragraph = document.createElement('p');
    paragraph.id = 'anchor';
    paragraph.append('Before ');
    const bold = document.createElement('b');
    bold.textContent = 'quoted';
    paragraph.append(bold, ' text after.');
    document.body.append(paragraph);
    const runs = textRuns(paragraph);
    const selected = document.createRange();
    selected.setStart(runs[1], 0);
    selected.setEnd(runs[2], 5);
    const anchor = anchorFromRange(
      paragraph,
      selected,
      paragraph.textContent!,
    )!;
    const original = resolveAnchor(runs, anchor)?.toString();
    paragraph.prepend('Intro. ');
    const shifted = resolveAnchor(textRuns(paragraph), anchor)?.toString();
    const fallback = anchorOffsets(paragraph.textContent!, {
      ...anchor,
      start: -1,
      end: 99,
    });
    const siblings = document.createElement('section');
    siblings.id = 'siblings';
    siblings.innerHTML = '<p>Same text</p><p>Same text</p>';
    document.body.append(siblings);
    const positional = ['nth-child(1)', 'last-child', 'only-of-type'].map(
      (position) =>
        !!findTarget({
          selector: '#siblings > p:' + position,
          text: 'Same text',
        }),
    );
    siblings.firstElementChild?.remove();
    positional.push(
      !!findTarget({
        selector: '#siblings > p:only-of-type',
        text: 'Same text',
      }),
    );
    return {
      anchor,
      original,
      shifted,
      fallback,
      missing: anchorOffsets('Wrong context quoted text here', anchor) ?? null,
      ambiguous:
        anchorOffsets('quote twice: quote', { quote: 'quote' }) ?? null,
      context: anchorOffsets('a quote. b quote!', {
        quote: 'quote',
        prefix: 'b ',
        suffix: '!',
      }),
      wrongId: !!findTarget({
        id: 'missing',
        selector: '#anchor',
        text: paragraph.textContent!,
      }),
      positional,
      legacy: resolveTextNode(paragraph, {
        textNode: 3,
        anchor: { quote: ' text after.' },
      })?.node.data,
    };
  }, fixtureUrl);
  expect(anchors).toEqual({
    anchor: {
      start: 7,
      end: 18,
      quote: 'quoted text',
      prefix: 'Before ',
      suffix: ' after.',
    },
    original: 'quoted text',
    shifted: 'quoted text',
    fallback: { start: 14, end: 25 },
    missing: null,
    ambiguous: null,
    context: { start: 11, end: 16 },
    wrongId: false,
    positional: [false, false, false, false],
    legacy: ' text after.',
  });
});
