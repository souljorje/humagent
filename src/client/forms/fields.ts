import type { PluginApi } from '@/plugin-api';
import { LIMITS } from '@/shared/limits';

export const fields: PluginApi['fields'] = {
  text: {
    render(document, value, field) {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = value ?? '';
      input.required = !!field.required;
      input.maxLength = LIMITS.text;
      return input;
    },
    read(control) {
      return (control as HTMLInputElement).value;
    },
    validate: (value): value is string =>
      typeof value === 'string' && value.length <= LIMITS.text,
    describe: (value) => value,
  },
  number: {
    render(document, value, { options, required }) {
      const input = document.createElement('input');
      input.type = 'number';
      input.value = value == null ? '' : String(value);
      input.required = !!required;
      if (options?.min !== undefined) input.min = String(options.min);
      if (options?.max !== undefined) input.max = String(options.max);
      input.step = String(options?.step ?? 'any');
      return input;
    },
    read(control) {
      const input = control as HTMLInputElement;
      if (input.validity.badInput) throw new Error('Enter a number.');
      return input.value === '' ? null : input.valueAsNumber;
    },
    validate(value, { options }): value is number | null {
      if (value === null) return true;
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (
        value < (options?.min ?? -Infinity) ||
        value > (options?.max ?? Infinity)
      )
        return false;
      if (!options?.step) return true;
      const steps = (value - (options.min ?? 0)) / options.step;
      return Math.abs(steps - Math.round(steps)) < 1e-7;
    },
    describe: (value) => value ?? '',
  },
  choice: {
    render(document, value, { options, required }) {
      const select = document.createElement('select');
      select.required = !!required;
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = 'Choose…';
      select.append(empty);
      const choices = options?.choices ?? [];
      for (const choice of choices) {
        const option = document.createElement('option');
        option.value = choice.value;
        option.textContent = choice.label;
        select.append(option);
      }
      select.selectedIndex =
        choices.findIndex((choice) => choice.value === value) + 1;
      return select;
    },
    read(control) {
      const select = control as HTMLSelectElement;
      return select.selectedIndex > 0 ? select.value : null;
    },
    isEmpty: (value) => value === null,
    validate: (value, { options }): value is string | null =>
      value === null ||
      !!options?.choices.some((choice) => choice.value === value),
    describe: (value, { options }) =>
      options?.choices.find((choice) => choice.value === value)?.label ?? '',
  },
};
