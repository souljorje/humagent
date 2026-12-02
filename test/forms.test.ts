import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { submissions } from '@/client/core/submissions';
import { fields } from '@/client/forms/fields';
import {
  describeFields,
  resolveFields,
  validateFields,
} from '@/client/forms/model';
import { pluginApi } from '@/client/page/changes';
import { pluginRegistry, reviewIngress } from '@/client/reviews';
import type { FieldType, FormSpec, Plugin } from '@/plugin-api';
import type { SavedReview } from '@/session';
import { LIMITS } from '@/shared/limits';

test('field validation checks required answers and bound options', () => {
  const label = { label: 'Name' };
  for (const value of ['', 'A name', 'x'.repeat(LIMITS.text + 1), 12]) {
    const valid = typeof value === 'string' && value.length <= LIMITS.text;
    assert.equal(fields.text.validate(value, label) === undefined, valid);
    assert.equal(
      pluginApi.changes.text.validate(value),
      valid ? undefined : 'Invalid change.',
    );
  }

  const number = fields.number({ min: 1, max: 5, step: 2 });
  const count = { label: 'Count' };
  assert.equal(number.validate(null, count), undefined);
  assert.equal(number.validate(3, count), undefined);
  assert.equal(number.describe(null, count), '');
  for (const invalid of [0, 2, 6, '3'])
    assert.equal(typeof number.validate(invalid, count), 'string');
  assert.equal(fields.number().validate(-1.5, count), undefined);

  const choice = fields.choice({
    choices: [
      { value: 'web', label: 'Website' },
      { value: 'none', label: 'No channel' },
    ],
  });
  const entries = resolveFields({
    channel: { label: 'Channel', type: choice, required: true },
  });
  // The default empty check refuses null, which the choice reads with no option.
  assert.throws(
    () => validateFields(entries, { channel: null }),
    /Channel is required/,
  );
  assert.throws(
    () => validateFields(entries, { channel: 'email' }),
    /valid value for Channel/,
  );
  assert.deepEqual(
    describeFields(validateFields(entries, { channel: 'none' })),
    [{ label: 'Channel', value: 'No channel' }],
  );
});

const toggle: FieldType<boolean, HTMLInputElement> = {
  render(document, value) {
    const control = document.createElement('input');
    control.type = 'checkbox';
    control.checked = value ?? false;
    return { control, read: () => control.checked };
  },
  validate(value) {
    if (typeof value !== 'boolean') return 'Choose whether to notify.';
  },
  describe: (value) => (value ? 'Yes' : 'No'),
};

const spec = {
  name: { label: 'Name', type: fields.text, required: true },
  notify: { label: 'Notify', type: toggle, initial: false },
} satisfies FormSpec;

test('resolved fields preserve order and refuse invalid declarations and data', () => {
  assert.throws(
    () => resolveFields({ constructor: spec.name }),
    /Invalid field name/,
  );
  assert.throws(() => resolveFields({ '': spec.name }), /Invalid field name/);
  const entries = resolveFields(spec);
  assert.throws(
    () => validateFields(entries, { name: 'Name', notify: 1 }),
    /Choose whether to notify/,
  );
  assert.throws(
    () => validateFields(entries, { name: 'Name' }),
    /Invalid form values/,
  );
  assert.deepEqual(
    describeFields(validateFields(entries, { notify: true, name: 'New' })),
    [
      { label: 'Name', value: 'New' },
      { label: 'Notify', value: 'Yes' },
    ],
  );
});

test('browser ingress validates fields, tools, and changes and reuses saved validation by draft version', () => {
  let checked = 0;
  let declarations = 0;
  const plugin = {
    id: 'test-tool',
    label: 'Test tool',
    fields() {
      declarations++;
      return spec;
    },
    validate: ({ data }) =>
      (data as { name: string }).name === 'blocked'
        ? 'Blocked by the tool.'
        : undefined,
    changes: {
      custom: {
        validate(value, context) {
          checked++;
          assert.ok(context);
          assert.deepEqual(Object.keys(context), ['api']);
          if (context.api.changes.text.validate(value) !== undefined)
            return 'Custom change needs text.';
        },
        describe: ({ value }) => ({ label: 'Custom', value }),
        prepare: () => undefined,
      },
    },
  } satisfies Plugin;
  for (const id of ['form', 'comment'])
    assert.throws(
      () => pluginRegistry([{ ...plugin, id }]),
      /reserved for the core/,
    );
  assert.equal(pluginRegistry([]).get('comment')?.label, 'Comment');
  const ingress = reviewIngress(pluginRegistry([plugin]));
  const review: SavedReview = {
    id: 'draft',
    tool: plugin.id,
    draftVersion: 1,
    data: { name: 'Saved', notify: true },
    targets: [{ id: 'headline' }],
    context: { page: '/index.html', revision: 'first' },
    changes: [
      {
        id: 'custom',
        order: 1,
        type: 'custom',
        target: 0,
        value: 'valid',
        oldValue: 'original',
      },
    ],
    summary: { title: plugin.label, items: [] },
  };
  const snapshot = (version: number, item: SavedReview) =>
    ingress.accept({
      version,
      session: {
        id: 'session',
        title: 'Test session',
        createdAt: 0,
        source: { kind: 'file', value: '/index.html' },
        instruction: '',
        ended: false,
        hasUnfinishedFeedback: false,
        pending: [item],
        sent: [],
      },
    });
  assert.throws(
    () =>
      ingress.summarize(
        plugin,
        { ...review, data: { name: '', notify: true } },
        review.targets,
      ),
    /Name is required/,
  );
  assert.throws(
    () =>
      ingress.summarize(
        plugin,
        { ...review, data: { name: 'blocked', notify: true } },
        review.targets,
      ),
    /Blocked by the tool/,
  );
  assert.equal(checked, 0);

  snapshot(1, review);
  const cached = ingress.changes(review);
  assert.equal(cached[0]?.values.value, 'valid');
  assert.equal(cached[0]?.values.oldValue, 'original');
  assert.equal(ingress.changes(review), cached);
  const duplicate = structuredClone(review);
  snapshot(2, duplicate);
  assert.equal(ingress.changes(duplicate), cached);
  assert.equal(checked, 1);

  const invalid = {
    ...review,
    draftVersion: 2,
    changes: [{ ...review.changes[0], value: 1 }],
  };
  snapshot(3, invalid);
  assert.equal(ingress.changes(invalid)[0], undefined);
  assert.equal(ingress.editable(invalid), false);
  assert.throws(
    () => ingress.summarize(plugin, invalid, review.targets),
    /Custom change needs text/,
  );
  assert.equal(checked, 3);

  const blocked = {
    ...review,
    draftVersion: 3,
    data: { name: 'blocked', notify: true },
  };
  snapshot(4, blocked);
  assert.equal(ingress.editable(blocked), false);
  assert.deepEqual(ingress.changes(blocked), []);
  const required = {
    ...review,
    draftVersion: 4,
    data: { name: ' ', notify: true },
  };
  snapshot(5, required);
  assert.equal(ingress.editable(required), false);
  assert.equal(checked, 3);
  assert.equal(declarations, 1);

  const form = {
    ...review,
    id: 'page-form',
    tool: 'form',
    targets: [],
    changes: [],
    data: { interests: ['a', 'b'], updates: true, contact: null },
  };
  snapshot(6, form);
  assert.equal(ingress.editable(form), true);
  const malformedForm = { ...form, draftVersion: 2, data: { count: 1 } };
  snapshot(7, malformedForm);
  assert.equal(ingress.editable(malformedForm), false);
});

test('only the latest queued answers for a replaced form reach the agent', async () => {
  const queue = submissions();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<void>();
  const written: string[] = [];
  queue.submit('answers', async () => async () => {
    started.resolve();
    await release.promise;
    written.push('In flight');
    return true;
  });
  await started.promise;

  queue.submit('answers', async () => async () => {
    written.push('Old form');
    return true;
  });
  queue.submit('answers', async () => {
    captured.resolve();
    return async () => {
      written.push('Replacement');
      return true;
    };
  });
  const send = queue.flush(
    () => new Set(['answers']),
    (saved) => saved,
  );
  await captured.promise;
  assert.deepEqual(written, []);
  release.resolve();
  assert.equal(await send, true);
  assert.deepEqual(written, ['In flight', 'Replacement']);
});

test('Send waits for pending saves and ignores a refusal for an absent key', async () => {
  const queue = submissions();
  const held = Promise.withResolvers<void>();
  const keys = new Set(['answers']);
  queue.submit('answers', async () => async () => {
    await held.promise;
    throw new Error('Refused');
  });
  const blocked = queue.flush(
    () => keys,
    (saved) => saved,
  );
  held.resolve();
  assert.equal(await blocked, false);
  assert.equal(queue.failure('answers'), 'Refused');

  keys.delete('answers');
  assert.equal(
    await queue.flush(
      () => keys,
      (saved) => saved,
    ),
    true,
  );
  keys.add('answers');
  await queue.submit('answers', async () => async () => true);
  assert.equal(queue.failure('answers'), '');
  assert.equal(
    await queue.flush(
      () => keys,
      (saved) => saved,
    ),
    true,
  );
});
