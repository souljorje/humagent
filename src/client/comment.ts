import type { Plugin } from '@/plugin-api';

import { icon } from './ui/kit/icons';

/** The tool ID of the core comment. Plugins cannot use it. */
export const COMMENT_TOOL = 'comment';

/** The core comment. A click opens it by default, and no setting removes it. */
export const comment: Plugin = {
  id: COMMENT_TOOL,
  label: 'Comment',
  target: 'elements',
  icon: icon('comment'),
  guidance: 'Use the comment and target to update the source.',
};
