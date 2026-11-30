import type { Plugin } from 'humagent/plugin';

export default {
  id: 'review-brief',
  label: 'Review brief',
  guidance: 'Use the brief to prioritize the requested revision.',
  fields: ({ api }) => ({
    audience: { label: 'Audience', type: api.fields.text, required: true },
    priority: {
      label: 'Priority',
      type: api.fields.choice,
      options: {
        choices: [
          { value: 'high', label: 'High priority' },
          { value: 'normal', label: 'Normal priority' },
          { value: '', label: 'No priority' },
        ],
      },
    },
  }),
} satisfies Plugin;
