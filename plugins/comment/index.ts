import type { Plugin } from 'humagent/plugin';

export default {
  id: 'comment',
  label: 'Comment',
  target: 'elements',
  icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5a9.5 9.5 0 0 1 19 0Z"/><path d="M7 9h9M7 13h6"/></svg>',
  guidance: 'Use the comment and target to update the source.',
} satisfies Plugin;
