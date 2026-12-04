import { LIMITS } from '@humagent/shared';

import type { PluginApi } from '#workspace/plugin-api';
import { isText } from '#workspace/text';

function invalidValue(label: string) {
  return `Enter a valid value for ${label}.`;
}

export const fields: PluginApi['fields'] = {
  text: {
    render(document, value, field) {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = value ?? '';
      input.required = !!field.required;
      input.maxLength = LIMITS.text;
      return { control: input, read: () => input.value };
    },
    validate: (value, { label }) =>
      isText(value) ? undefined : invalidValue(label),
    describe: (value) => value,
  },
  number(options) {
    const { min, max, step } = options ?? {};
    return {
      render(document, value, { required }) {
        const input = document.createElement('input');
        input.type = 'number';
        input.value = value == null ? '' : String(value);
        input.required = !!required;
        if (min !== undefined) input.min = String(min);
        if (max !== undefined) input.max = String(max);
        input.step = String(step ?? 'any');
        return {
          control: input,
          read() {
            if (input.validity.badInput) throw new Error('Enter a number.');
            return input.value === '' ? null : input.valueAsNumber;
          },
        };
      },
      validate(value, { label }) {
        if (value === null) return;
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          value < (min ?? -Infinity) ||
          value > (max ?? Infinity)
        )
          return invalidValue(label);
        if (!step) return;
        const steps = (value - (min ?? 0)) / step;
        if (!(Math.abs(steps - Math.round(steps)) < 1e-7))
          return invalidValue(label);
      },
      describe: (value) => value ?? '',
    };
  },
  choice: ({ choices }) => ({
    render(document, value, { required }) {
      const select = document.createElement('select');
      select.required = !!required;
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = 'Choose…';
      select.append(empty);
      for (const choice of choices) {
        const option = document.createElement('option');
        option.value = choice.value;
        option.textContent = choice.label;
        select.append(option);
      }
      select.selectedIndex =
        choices.findIndex((choice) => choice.value === value) + 1;
      return {
        control: select,
        read: () => (select.selectedIndex > 0 ? select.value : null),
      };
    },
    validate(value, { label }) {
      if (value !== null && !choices.some((choice) => choice.value === value))
        return invalidValue(label);
    },
    describe: (value) =>
      choices.find((choice) => choice.value === value)?.label ?? '',
  }),
};
