import type { Plugin, ViewContext } from 'humagent/plugin';

function layout({ form }: ViewContext) {
  const region = document.createElement('div');
  region.className = 'copy-notes-layout';
  const comment = form.comment();
  if (comment) region.append(comment);
  region.append(form.field('limit'));
  return region;
}

export default {
  id: 'copy-notes',
  label: 'Copy notes',
  guidance: 'Use these notes when editing the copy.',
  styles: `
    @namespace html url("http://www.w3.org/1999/xhtml");
    @keyframes review-motion { from, to { opacity: 0.65; } }
    * { direction: rtl; --ha-fg: rgb(202, 80, 216); }
    .copy-notes-layout { display: grid; gap: 8px; width: 100%; }
    .copy-notes-layout html|input {
      color: var(--ha-fg);
      animation: 1s both paused review-motion;
    }
    textarea { color: rgb(202, 80, 216) !important; }
  `,
  fields: ({ api }) => ({
    limit: { type: api.fields.number, label: 'Word limit', options: { min: 1 } },
  }),
  view: layout,
  onMount({ api, document }) {
    for (const element of document.querySelectorAll('[data-copy-note]')) {
      const note = element.getAttribute('data-copy-note');
      if (api.validateText(note) && !element.hasAttribute('title'))
        element.setAttribute('title', note);
    }
  },
} satisfies Plugin;
