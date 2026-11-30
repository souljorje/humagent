import type { Field, Plugin } from 'humagent/plugin';

const tone: Field<string> = {
  label: 'Tone',
  type: { validate: (value): value is string => typeof value === 'string' },
  initial: 'Direct',
};

export default {
  id: 'copy-notes',
  label: 'Copy notes',
  fields: { tone },
  guidance: 'Use these notes when editing the copy.',
  onMount({ document }) {
    const field = this.fields?.tone;
    if (!field) return;
    document.dispatchEvent(
      new CustomEvent('copy-notes-ready', {
        detail: {
          label: field.label,
          initial: field.initial,
          acceptsText: field.type.validate('Direct'),
          acceptsNumber: field.type.validate(42),
        },
      }),
    );
  },
} satisfies Plugin;
