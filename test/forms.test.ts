import { test } from 'bun:test';
import assert from 'node:assert/strict';
import type { FieldType, FormSpec, Plugin } from '@/plugin-api';
import type { SavedReview } from '@/session';
import { fields } from '@/client/forms/fields';
import {
  describeFields,
  formModel,
  validateFields,
} from '@/client/forms/model';
import { reviewIngress } from '@/client/reviews';

class Control {
  value = '';
  selectedIndex = -1;
  valueAsNumber = Number.NaN;
  validity = { badInput: false };
  children: Control[] = [];
  textContent = '';
  append(...items: Control[]) {
    this.children.push(...items);
  }
}

const document = { createElement: () => new Control() } as unknown as Document;

test('field types read, validate, and describe empty, valid, and invalid values', () => {
  const label = { label: 'Name' };
  const text = fields.text.render(
    document,
    undefined,
    label,
  ) as HTMLInputElement;
  assert.equal(fields.text.read(text, label), '');
  text.value = 'A name';
  assert.equal(fields.text.describe(text.value, label), 'A name');
  assert.equal(fields.text.validate(12, label), false);

  const bounds = { label: 'Count', options: { min: 1, max: 5, step: 2 } };
  const number = fields.number.render(document, null, bounds);
  assert.equal(fields.number.read(number, bounds), null);
  const numberControl = number as unknown as Control;
  numberControl.value = '3';
  numberControl.valueAsNumber = 3;
  assert.equal(fields.number.read(number, bounds), 3);
  assert.equal(fields.number.describe(null, bounds), '');
  assert.equal(fields.number.validate(2, bounds), false);
  assert.equal(fields.number.validate(6, bounds), false);
  assert.equal(fields.number.validate(3, bounds), true);
  numberControl.validity.badInput = true;
  assert.throws(() => fields.number.read(number, bounds), /Enter a number/);

  const options = {
    label: 'Channel',
    options: {
      choices: [
        { value: 'web', label: 'Website' },
        { value: '', label: 'No channel' },
      ],
    },
  };
  const choice = fields.choice.render(
    document,
    undefined,
    options,
  ) as HTMLSelectElement;
  assert.equal(fields.choice.read(choice, options), null);
  assert.equal(fields.choice.validate('email', options), false);
  choice.selectedIndex = 1;
  choice.value = 'web';
  assert.equal(fields.choice.read(choice, options), 'web');
  assert.equal(fields.choice.describe('web', options), 'Website');
  choice.selectedIndex = 2;
  choice.value = '';
  assert.equal(fields.choice.read(choice, options), '');
  const savedChoice = fields.choice.render(
    document,
    '',
    options,
  ) as HTMLSelectElement;
  assert.equal(savedChoice.selectedIndex, 2);
  const requiredChoice = {
    channel: { ...options, type: fields.choice, required: true },
  };
  assert.throws(
    () => validateFields(requiredChoice, { channel: null }),
    /Channel is required/,
  );
  assert.deepEqual(
    describeFields(validateFields(requiredChoice, { channel: '' })),
    [{ label: 'Channel', value: 'No channel' }],
  );
});

const toggle: FieldType<boolean> = {
  render(document, value) {
    const control = document.createElement('input');
    control.value = String(value ?? false);
    return control;
  },
  read: (control) => (control as HTMLInputElement).value === 'true',
  validate: (value): value is boolean => typeof value === 'boolean',
  describe: (value) => (value ? 'Yes' : 'No'),
};

const spec = {
  name: { label: 'Name', type: fields.text, required: true },
  notify: { label: 'Notify', type: toggle, initial: false },
} satisfies FormSpec;

test('the form model shares defaults, saved values, controls, and validation with custom layouts', () => {
  const comment = document.createElement('textarea');
  const blank = formModel(document, spec, undefined, () => comment);
  assert.deepEqual(blank.values(), { name: '', notify: false });
  assert.throws(() => validateFields(spec, blank.values()), /Name is required/);
  assert.throws(
    () => validateFields(spec, { name: 'Name', notify: 1 }),
    /valid value for Notify/,
  );
  assert.throws(
    () => validateFields(spec, { name: 'Name' }),
    /Invalid form values/,
  );

  const model = formModel(
    document,
    spec,
    { name: 'Saved', notify: true },
    () => comment,
  );
  const label = model.field('name') as unknown as Control;
  assert.equal(model.field('name'), label as unknown as HTMLElement);
  assert.equal(label.children[0].textContent, 'Name');
  assert.equal(label.children[1].value, 'Saved');
  assert.equal(model.comment(), comment);
  label.children[1].value = 'New';
  assert.deepEqual(model.values(), { name: 'New', notify: true });
  assert.deepEqual(describeFields(validateFields(spec, model.values())), [
    { label: 'Name', value: 'New' },
    { label: 'Notify', value: 'Yes' },
  ]);
});

test('browser ingress validates fields, tools, and changes and reuses saved validation by draft version', () => {
  let checked = 0;
  const plugin = {
    id: 'test-tool',
    label: 'Test tool',
    fields: spec,
    validate: ({ data }) =>
      (data as { name: string }).name === 'blocked'
        ? 'Blocked by the tool.'
        : undefined,
    changes: {
      custom: {
        validate(value): value is string {
          checked++;
          return typeof value === 'string';
        },
        describe: ({ value }) => ({ label: 'Custom', value }),
        prepare: () => undefined,
      },
    },
  } satisfies Plugin;
  const ingress = reviewIngress(new Map([[plugin.id, plugin]]));
  const review: SavedReview = {
    id: 'draft',
    tool: plugin.id,
    draftVersion: 1,
    data: { name: 'Saved', notify: true },
    targets: [{ id: 'headline' }],
    context: { page: '/index.html', revision: 'first' },
    changes: [
      { id: 'custom', order: 1, type: 'custom', target: 0, value: 'valid' },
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
    /Invalid change/,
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
});
