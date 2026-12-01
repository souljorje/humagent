import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';

import type { ChangeContext, ChangeType } from '../../src/plugin-api';
import type { OpenOnlyResult } from '../../src/protocol';
import { expect, test } from './fixtures';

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

test('plain-object plugins use host Save and custom changes', async ({
  page,
  humagent,
}) => {
  await page.route(clientPattern, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: script }),
  );
  const opened = await humagent
    .run('demo', '--no-open')
    .result<OpenOnlyResult>();
  const source = opened.source.value;
  const note = 'Keep these control labels direct.';
  const html = fs.readFileSync(source, 'utf8');
  fs.writeFileSync(
    source,
    html.replace(
      'id="controls-title"',
      'id="controls-title" data-copy-note="' + note + '"',
    ),
  );
  await page.goto(opened.url);
  await humagent.ready();
  const toolbar = page.getByRole('toolbar');
  await expect(toolbar.getByRole('button')).toHaveText([
    'Browse',
    'Select',
    'Comment',
    'Review brief',
    'Copy notes',
    'Change title',
  ]);
  const controls = page.locator('#controls-title');
  await toolbar.getByRole('button', { name: 'Copy notes' }).click();
  await controls.click();
  const copyPanel = page.getByRole('dialog', { name: 'Copy notes' });
  await expect(copyPanel).toContainText(note);
  await expect(copyPanel).toContainText('Targets: 1');
  const notes = copyPanel.getByRole('textbox', { name: 'Review comment' });
  const limit = copyPanel.getByRole('spinbutton', { name: 'Word limit' });
  const instruction = page.getByRole('textbox', { name: 'Instruction' });
  await instruction.evaluate((el) => {
    const root = el.getRootNode() as ShadowRoot;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      @keyframes review-motion { from, to { opacity: 0.8; } }
      .composer textarea { animation: 1s both paused review-motion; }
    `);
    root.adoptedStyleSheets = [sheet, ...root.adoptedStyleSheets];
  });
  const purple = 'rgb(202, 80, 216)';
  await expect(limit).toHaveCSS('color', purple);
  await expect(limit).toHaveCSS('opacity', '0.65');
  await expect(instruction).toHaveCSS('opacity', '0.8');
  await expect(limit).toHaveCSS('direction', 'rtl');
  await expect(notes).toHaveCSS('direction', 'ltr');
  await expect(notes).toHaveCSS(
    'color',
    await instruction.evaluate((el) => getComputedStyle(el).color),
  );
  const fieldShadow = await instruction.evaluate(
    (el) => getComputedStyle(el).boxShadow,
  );
  expect(fieldShadow).not.toBe('none');
  await expect(notes).toHaveCSS('box-shadow', fieldShadow);
  await expect(limit).toHaveCSS('box-shadow', fieldShadow);
  const panelHeight = (await copyPanel.boundingBox())!.height;
  const saveCopy = copyPanel.getByRole('button', { name: 'Save', exact: true });
  const copyError = copyPanel.getByRole('alert');
  await expect(limit).toHaveValue('');
  await limit.press('-');
  await saveCopy.click();
  await expect(copyError).toHaveText('Word limit: Enter a number.');
  await limit.fill('13');
  await saveCopy.click();
  await expect(copyError).toHaveText('Use a word limit other than 13.');
  await notes.fill('Use a direct tone.');
  await limit.fill('32');
  await saveCopy.click();
  const copyDraft = page
    .locator('.drafts li')
    .filter({ hasText: 'Copy notes' });
  await expect(copyDraft).toContainText('Word limit: 32');
  await expect(copyDraft).toContainText('Purpose: Copy review');
  await expect(copyDraft).toContainText('Use a direct tone.');
  const copyMarker = page.getByRole('button', { name: /Draft .*Copy notes/ });
  const editCopy = copyPanel.getByRole('button', { name: 'Edit', exact: true });
  const dock = page.locator('.dock');
  await controls.evaluate(
    (el: HTMLElement, top) => {
      el.style.cssText = `position: fixed; margin: 0; right: 24px; top: ${top}px; height: 20px;`;
    },
    (await dock.boundingBox())!.y - panelHeight - 42,
  );
  await copyMarker.click();
  await editCopy.click();
  await expect(limit).toHaveValue('32');
  await expect(notes).toHaveValue('Use a direct tone.');
  await copyPanel.evaluate((panel) => {
    const root = panel.getRootNode() as ShadowRoot;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('.panel .actions .primary { width: 72px; }');
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  });
  const beforeLabel = (await copyPanel.boundingBox())!.height;
  const clearance = async () => {
    const panel = (await copyPanel.boundingBox())!;
    return (await dock.boundingBox())!.y - panel.y - panel.height;
  };
  await expect.poll(clearance).toBeGreaterThanOrEqual(9);
  await copyPanel.getByRole('button', { name: 'Disable host Save' }).click();
  await expect
    .poll(async () => (await copyPanel.boundingBox())!.height)
    .toBeGreaterThan(beforeLabel);
  await expect.poll(clearance).toBeGreaterThanOrEqual(9);
  const saveFixed = copyPanel.getByRole('button', { name: 'Save fixed limit' });
  await expect(saveFixed).toBeDisabled();
  await limit.fill('13');
  await copyPanel.getByRole('button', { name: 'Use fixed limit' }).click();
  await saveFixed.click();
  await expect(copyDraft).toContainText('Word limit: 40');
  await expect(copyDraft).toContainText('Purpose: Fixed limit');
  await copyMarker.click();
  await editCopy.click();
  await expect(limit).toHaveValue('40');
  await limit.fill('13');
  await copyPanel.getByRole('button', { name: 'Submit fixed limit' }).click();
  await expect(copyDraft).toContainText('Word limit: 48');
  await expect(copyDraft).toContainText('Purpose: Direct submit');

  await toolbar.getByRole('button', { name: 'Change title' }).click();
  const headline = page.locator('#headline');
  await headline.click({ modifiers: ['Shift'] });
  const panel = page.getByRole('dialog', { name: 'Change title' });
  const titleInput = panel.getByRole('textbox', { name: 'Title' });
  await expect(
    panel.getByRole('textbox', { name: 'Review comment' }),
  ).toBeHidden();
  const title = '<b>Plain title</b>';
  const saveTitle = panel.getByRole('button', { name: 'Save title' });
  await expect(titleInput).toHaveCSS('color', purple);
  await expect(titleInput).toHaveCSS('opacity', '0.9');
  await expect(instruction).toHaveCSS('opacity', '0.8');
  await expect(titleInput).toHaveCSS('direction', 'ltr');
  await expect(saveTitle).not.toHaveCSS('color', purple);
  await expect(
    toolbar.getByRole('button', { name: 'Change title' }),
  ).not.toHaveCSS('color', purple);
  await expect(page.locator('.mock-nav strong')).not.toHaveCSS('color', purple);
  await titleInput.fill(title);
  await saveTitle.click();
  await expect(headline).toHaveAttribute('title', title);
  await expect(headline.locator('[data-title-preview]')).toHaveCSS(
    'color',
    purple,
  );
  await expect(headline.locator('[data-title-preview]')).toHaveCSS(
    'opacity',
    '0.9',
  );
  const titleDraft = page.locator('.drafts li').filter({ hasText: title });
  const summary = 'Title revision Page title: null → ' + title;
  await expect(titleDraft).toContainText(summary);
  await page.getByRole('button', { name: /Draft .*Title revision/ }).click();
  await expect(panel).toContainText(summary);
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(titleInput).toHaveValue(title);
  await expect(
    panel.getByRole('textbox', { name: 'Review comment' }),
  ).toBeHidden();
  const revisedTitle = 'Revised title';
  await titleInput.fill(revisedTitle);
  await saveTitle.click();
  await expect(headline).toHaveAttribute('title', revisedTitle);
  await page.reload();
  await humagent.ready();
  await expect(headline).toHaveAttribute('title', revisedTitle);
  await page
    .locator('.drafts li')
    .filter({ hasText: revisedTitle })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(headline).not.toHaveAttribute('title');

  // A view receives every selected element.
  await toolbar.getByRole('button', { name: 'Select' }).click();
  await headline.click();
  await controls.click({ modifiers: ['Shift'] });
  await expect(
    toolbar.getByRole('button', { name: 'Change title' }),
  ).toBeDisabled();
  await expect(
    toolbar.getByRole('button', { name: 'Comment', exact: true }),
  ).toBeEnabled();
  await toolbar.getByRole('button', { name: 'Copy notes' }).click();
  await expect(copyPanel).toContainText('Targets: 2');
  await copyPanel.getByRole('button', { name: 'Cancel' }).click();
  await expect(copyPanel).toBeHidden();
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
    const apply = (
      changes: readonly {
        order: number;
        type: ChangeType;
        context: Omit<ChangeContext, 'api' | 'preview'>;
      }[],
    ) =>
      applyPreviews(
        changes.flatMap(({ order, type, context }) => {
          const { element } = context;
          if (type.validate(context.value, { api }) !== undefined) return [];
          const prepared = type.prepare({
            api,
            ...context,
            preview(content) {
              const host = document.createElement('span');
              host.append(content);
              return host;
            },
          });
          return prepared ? [{ order, element, prepared }] : [];
        }),
      );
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
      textNode: original,
      textNodeIndex: 0,
    };
    const markup = '<img src=x onerror="window.changed = 1">';
    const text = {
      order: 2,
      type: api.changes.text,
      context: { ...context, value: markup },
    };
    const color = {
      order: 1,
      type: api.changes.style,
      context: { ...context, value: { color: 'red', 'font-weight': '700' } },
    };
    const later = {
      order: 3,
      type: api.changes.style,
      context: { ...context, value: { color: 'blue' } },
    };
    const receiverUndo = applyPreviews([
      {
        order: 1,
        element,
        prepared: {
          keys: [api.keys.attribute('title')],
          apply(winners) {
            const key = this.keys[0]!;
            if (winners.has(key)) element.title = key;
            return () => element.removeAttribute('title');
          },
        },
      },
    ]);
    const receiverTitle = element.title;
    undoPreviews(receiverUndo);
    let undo = apply([later, text, color]);
    const active = [
      original.data,
      element.style.color,
      element.style.fontWeight,
      sibling.textContent,
      element.children.length,
    ];
    undoPreviews(undo);
    undo = apply([text, color]);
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
    const expanded = apply([
      { ...color, context: { ...context, value: { margin: '4px' } } },
      { ...later, context: { ...context, value: { 'margin-left': '8px' } } },
    ]);
    const shorthand = [element.style.marginTop, element.style.marginLeft];
    undoPreviews(expanded);
    const margin = element.style.margin;
    const reasserted = apply([later]);
    element.setAttribute('style', element.getAttribute('style')!);
    undoPreviews(reasserted);
    const sourceColor = element.style.color;
    element.style.cssText = 'color: red;';
    const revised = apply([later]);
    element.style.cssText = 'color: blue; font-weight: 500;';
    undoPreviews(revised);
    const replacedStyles = [element.style.color, element.style.fontWeight];
    element.style.color = 'red';
    const adjacent = apply([color, later]);
    element.style.fontWeight = '600';
    undoPreviews(adjacent);
    const adjacentStyles = [element.style.color, element.style.fontWeight];
    const claimed = apply([color, later]);
    element.style.fontWeight = '800';
    await Promise.resolve();
    element.style.fontWeight = '700';
    undoPreviews(claimed);
    const claimedStyles = [element.style.color, element.style.fontWeight];

    const title = { name: 'title', value: markup };
    const attrUndo = apply([
      {
        order: 1,
        type: api.changes.attribute,
        context: { ...context, value: title },
      },
    ]);
    const attribute = [
      element.getAttribute('title'),
      element.getAttribute('name'),
    ];
    element.title = 'Source title';
    undoPreviews(attrUndo);

    const removeUndo = apply([
      {
        order: 1,
        type: api.changes.remove,
        context: { ...context, value: true },
      },
    ]);
    const removed = [
      element.hidden,
      element.isConnected,
      getComputedStyle(element).display,
    ];
    undoPreviews(removeUndo);
    const adopted = apply([
      { ...text, context: { ...context, value: 'Adopted text' } },
    ]);
    original.data = 'Adopted text';
    undoPreviews(adopted);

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
    const undoNative = apply([
      {
        order: 1,
        type: api.changes.html,
        context: { ...context, value: html },
      },
    ]);
    const nativeHTML = element.innerHTML;
    element.setAttribute('aria-label', 'Source label');
    await Promise.resolve();
    undoPreviews(undoNative);
    const restoredNodes =
      element.firstChild === original && element.lastChild === sibling;
    Object.defineProperty(element, 'setHTML', { value: undefined });
    const htmlPreview = {
      order: 1,
      type: api.changes.html,
      context: { ...context, value: '<b>Preview HTML</b>' },
    };
    const renderedHTML = apply([htmlPreview, later]);
    const htmlWithColor = [element.innerHTML, element.style.color];
    undoPreviews(renderedHTML);
    const htmlAndColorRestored = [
      element.firstChild === original && element.lastChild === sibling,
      element.style.color,
    ];
    const laterText = apply([htmlPreview, text]);
    const textWins = [element.textContent, element.firstChild === original];
    undoPreviews(laterText);
    const laterHTML = apply([{ ...htmlPreview, order: 3 }, text]);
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
    const laterNestedText = apply([htmlPreview, nestedText]);
    const nestedTextWins = [sibling.isConnected, sibling.textContent];
    undoPreviews(laterNestedText);

    const updatedDescendant = apply([htmlPreview]);
    element.firstElementChild!.setAttribute('aria-label', 'Source child');
    undoPreviews(updatedDescendant);
    const sourceDescendant = element.innerHTML;
    element.replaceChildren(original, sibling);

    const undoFallback = apply([
      {
        order: 1,
        type: api.changes.html,
        context: { ...context, value: html },
      },
    ]);
    const fallbackHTML = element.innerHTML;
    element.append(document.createTextNode(' source update'));
    undoPreviews(undoFallback);

    return {
      receiverTitle,
      active,
      previous,
      restored,
      shorthand,
      margin,
      sourceColor,
      replacedStyles,
      adjacentStyles,
      claimedStyles,
      attribute,
      sourceTitle: element.title,
      removed,
      shown: !element.hidden,
      adopted: original.data,
      blocked: [
        api.changes.style.validate({ background: 'url(/draft)' }),
        api.changes.style.validate({ background: 'u\\72l(/draft)' }),
        api.changes.style.validate({ background: 'var(--image)' }),
        api.changes.attribute.validate({ name: 'onclick', value: markup }),
        api.changes.attribute.validate({
          name: 'href',
          value: 'javascript:window.changed=1',
        }),
      ].map((message) => typeof message === 'string'),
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
    receiverTitle: 'attribute:title',
    active: [markup, 'blue', '700', 'Other run', 1],
    previous: ['red', markup],
    restored: ['Source text', 'green', 'important', '500'],
    shorthand: ['4px', '8px'],
    margin: '',
    sourceColor: 'blue',
    replacedStyles: ['blue', '500'],
    adjacentStyles: ['red', '600'],
    claimedStyles: ['red', '700'],
    attribute: [markup, null],
    sourceTitle: 'Source title',
    removed: [true, true, 'none'],
    shown: true,
    adopted: 'Adopted text',
    blocked: [true, true, true, true, true],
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
      restoreAnchor,
      restoreRange,
      restoreSelection,
      textRuns,
      findTarget,
      resolveTargetText,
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
    const originalRange = resolveAnchor(runs, anchor)!;
    const original = restoreRange(paragraph, originalRange)?.toString();
    paragraph.prepend('Intro. ');
    const shiftedRange = resolveAnchor(textRuns(paragraph), anchor)!;
    const shifted = restoreRange(paragraph, shiftedRange)?.toString();
    const fallback = anchorOffsets(paragraph.textContent!, {
      ...anchor,
      start: -1,
      end: 99,
    });
    runs[1].data = 'A quoted';
    const shiftedEndpoint = restoreRange(paragraph, shiftedRange);
    const repeated = document.createElement('p');
    const originalCopy = 'A quick brown fox jumps';
    const run = document.createTextNode(originalCopy);
    repeated.append(run);
    document.body.append(repeated);
    const excerpt = { quote: 'quick brown fox' };
    const sourceExcerpt = resolveAnchor([run], excerpt)!;
    run.data = 'The quick brown fox sleeps';
    const previewOffset =
      restoreRange(repeated, sourceExcerpt)?.startOffset ?? null;
    const previewExcerpt = resolveAnchor([run], excerpt)!;
    run.data = originalCopy;
    const sourceOffset = restoreSelection(
      repeated,
      previewExcerpt,
    )?.startOffset;
    run.data = 'a cat. b cat!';
    const firstCat = resolveAnchor([run], { quote: 'cat', prefix: 'a ' })!;
    const secondCat = resolveAnchor([run], { quote: 'cat', prefix: 'b ' })!;
    run.data = 'Intro. a cat. b cat!';
    const shiftedCopies = [firstCat, secondCat].map(
      (bounds) => restoreRange(repeated, bounds)?.startOffset,
    );
    run.data = 'b cat!';
    const afterPreview = [firstCat, secondCat].map(
      (bounds) => restoreRange(repeated, bounds)?.startOffset ?? null,
    );
    run.data = 'cat cat';
    const sameEnds = resolveAnchor([run], { quote: 'cat', prefix: 'cat ' })!;
    run.data = 'cat';
    const mergedCopies = restoreRange(repeated, sameEnds)?.startOffset ?? null;
    run.data = 'cat A cat BC';
    const removedFirst = resolveAnchor([run], { quote: 'cat', suffix: ' A ' })!;
    run.data = 'cat C';
    const ambiguousDeletion =
      restoreRange(repeated, removedFirst)?.startOffset ?? null;
    const movedCopy = document.createElement('p');
    movedCopy.innerHTML = 'cat then dog <em>bird</em>';
    document.body.append(movedCopy);
    const [originalRun, otherRun] = textRuns(movedCopy);
    const cat = resolveAnchor([originalRun, otherRun], {
      quote: 'cat',
      suffix: ' then dog bird',
    })!;
    originalRun.data = 'then dog ';
    otherRun.data = 'cat';
    const insertedCopy = restoreAnchor(movedCopy, cat)?.toString() ?? null;
    const siblings = document.createElement('section');
    siblings.id = 'siblings';
    siblings.innerHTML = '<p>Same text</p><p>Same text</p>';
    document.body.append(siblings);
    const positional = [
      'nth-child(1)',
      'nth-of-type(1)',
      'only-of-type',
      'nth-child(1 of :not(.hidden))',
    ].map((position) => ({
      selector: '#siblings > p:' + position,
      text: 'Same text',
    }));
    const equalTexts = positional.map((locator) => !!findTarget(locator));
    const sameRevision =
      findTarget(positional[0]!, true) === siblings.firstElementChild;
    siblings.firstElementChild!.textContent = 'Different text';
    const moved = positional.map(
      (locator) => findTarget(locator) === siblings.lastElementChild,
    );
    const locator = { selector: '#siblings > p', text: 'Same text' };
    const ambiguousSelector = !!findTarget(locator);
    siblings.firstElementChild?.remove();
    const singleSelector = !!findTarget(locator);
    siblings.innerHTML =
      '<p>Same text</p><p>Same text</p><p>Different text</p>';
    const multiPosition = {
      ...locator,
      selector: locator.selector + ':nth-child(odd)',
    };
    const revisionDisambiguates = [
      findTarget(multiPosition) === undefined,
      findTarget(multiPosition, true) === siblings.firstElementChild,
    ];
    const duplicates = document.createElement('p');
    const first = document.createTextNode('cat');
    const second = document.createTextNode('cat');
    duplicates.append(first, ' and ', second);
    const indexed = { textNode: 2, anchor: { quote: 'cat', suffix: ' and ' } };
    const beforeShift = resolveTargetText(duplicates, indexed, new Map());
    duplicates.prepend(document.createElement('b'));
    const afterShift = resolveTargetText(duplicates, indexed, new Map());
    second.data = 'dog';
    const uniqueAfterShift = resolveTargetText(duplicates, indexed, new Map());
    return {
      anchor,
      original,
      shifted,
      shiftedEndpoint: [
        shiftedEndpoint?.startOffset,
        shiftedEndpoint?.toString(),
      ],
      fallback,
      previewOffset,
      sourceOffset,
      shiftedCopies,
      afterPreview,
      mergedCopies,
      ambiguousDeletion,
      insertedCopy,
      uniqueFallback: anchorOffsets('Wrong context quoted text here', anchor),
      ambiguousFallback:
        anchorOffsets('Wrong context quoted text here quoted text', anchor) ??
        null,
      ambiguous:
        anchorOffsets('quote twice: quote', { quote: 'quote' }) ?? null,
      ambiguousContext:
        anchorOffsets('a quote. a quote.', {
          start: 2,
          end: 7,
          quote: 'quote',
          prefix: 'a ',
          suffix: '.',
        }) ?? null,
      context: anchorOffsets('a quote. b quote!', {
        quote: 'quote',
        prefix: 'b ',
        suffix: '!',
      }),
      selectorFallback:
        findTarget({
          id: 'missing',
          selector: '#anchor',
          text: paragraph.textContent!,
        }) === paragraph,
      ambiguousSelector,
      singleSelector,
      equalTexts,
      sameRevision,
      moved,
      revisionDisambiguates,
      shiftedLegacy: [
        beforeShift?.text?.node === second,
        afterShift === undefined,
        uniqueAfterShift?.range?.start.node === first,
        uniqueAfterShift?.text === undefined,
      ],
      legacy: resolveTargetText(
        paragraph,
        {
          textNode: 3,
          anchor: { quote: ' text after.' },
        },
        new Map(),
      )?.text?.node.data,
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
    shiftedEndpoint: [2, 'quoted text'],
    fallback: { start: 14, end: 25 },
    previewOffset: null,
    sourceOffset: 2,
    shiftedCopies: [9, 16],
    afterPreview: [null, 2],
    mergedCopies: null,
    ambiguousDeletion: null,
    insertedCopy: null,
    uniqueFallback: { start: 14, end: 25 },
    ambiguousFallback: null,
    ambiguous: null,
    ambiguousContext: null,
    context: { start: 11, end: 16 },
    selectorFallback: true,
    ambiguousSelector: false,
    singleSelector: true,
    equalTexts: [true, true, false, true],
    sameRevision: true,
    moved: [true, true, true, true],
    revisionDisambiguates: [true, true],
    shiftedLegacy: [true, true, true, true],
    legacy: ' text after.',
  });
});
