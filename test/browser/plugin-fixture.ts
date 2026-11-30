import brief from '../../examples/plugins/brief';
import copyNotes from '../../examples/plugins/copy-notes';
import title from '../../examples/plugins/title';
import type { OwnerBootstrap } from '../../src/protocol';
import { readBootstrap } from '../../src/client/page/bootstrap';
import { start } from '../../src/client/start';

export {
  anchorFromRange,
  anchorOffsets,
  captureAnchor,
  resolveAnchor,
  restoreAnchor,
  restoreRange,
  restoreSelection,
  textRuns,
} from '../../src/client/page/anchors';
export { pluginApi } from '../../src/client/page/changes';
export { applyPreviews, undoPreviews } from '../../src/client/page/previews';
export { findTarget, resolveTargetText } from '../../src/client/page/targets';

const bootstrap = readBootstrap<OwnerBootstrap>();
if (bootstrap?.page) start(bootstrap, [brief, copyNotes, title]);
