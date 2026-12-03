import { commentTool } from '@humagent/contracts/values';

import type { Plugin } from '#workspace/plugin-api';

import { icon } from './ui/kit/icons';

/** The tool ID of the core comment. Plugins cannot use it. */
export const COMMENT_TOOL = commentTool.id;

/** The core comment. A click opens it by default, and no setting removes it. */
export const comment: Plugin = {
  ...commentTool,
  target: 'elements',
  icon: icon('comment'),
};
