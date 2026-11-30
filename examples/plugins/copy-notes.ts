import type { Plugin } from 'humagent/plugin';

export default {
  id: 'copy-notes',
  label: 'Copy notes',
  guidance: 'Use these notes when editing the copy.',
  onMount({ api, document }) {
    for (const element of document.querySelectorAll('[data-copy-note]')) {
      const note = element.getAttribute('data-copy-note');
      if (api.validateText(note) && !element.hasAttribute('title'))
        element.setAttribute('title', note);
    }
  },
} satisfies Plugin;
