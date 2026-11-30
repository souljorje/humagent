import type { Plugin } from '../../src/plugin-api';

export default {
  id: 'comment',
  label: 'Comment',
  icon: 'comment',
  onSelect(api) {
    api.openComment();
  },
} satisfies Plugin;
