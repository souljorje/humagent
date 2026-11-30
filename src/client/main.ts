import comment from '../../plugins/comment';
import type { PluginApi } from '@/plugin-api';
import { OWNER_KEY_STORAGE, type OwnerBootstrap } from '@/protocol/contracts';
import type { Context, Target } from '@/session';
import variables from '@/shared/styles/variables.css?inline';
import { ownerSession, type OwnerSession } from './core/session';
import { readBootstrap } from './page/bootstrap';
import {
  inspectPage,
  lookupPage,
  mountOverlay,
  pageContext,
  watchPage,
} from './page/page';
import { listenForSelection } from './page/targets';
import { createOverlay } from './ui/overlay';
import css from './ui/styles.css?inline';

function ownerKey() {
  try {
    return localStorage.getItem(OWNER_KEY_STORAGE);
  } catch {
    return null;
  }
}

function saveComment(
  session: OwnerSession,
  target: Target,
  context: Context,
  value: string,
) {
  return session.saveDraft({
    review: {
      tool: comment.id,
      targets: [target],
      changes: [],
      summary: { title: comment.label, items: [], comment: value },
      context,
    },
  });
}

async function sendFeedback(
  session: OwnerSession,
  bootstrap: OwnerBootstrap,
  instruction: string | undefined,
) {
  if (instruction !== undefined && !(await session.setInstruction(instruction)))
    return;
  const resolution = lookupPage(
    bootstrap,
    session.snapshot()?.session.pending ?? [],
  );
  await session.send({ revision: bootstrap.revision, resolution });
}

function start(bootstrap: OwnerBootstrap) {
  const session = ownerSession(bootstrap.origin, ownerKey());
  const styles = new CSSStyleSheet();
  styles.replaceSync(variables + css);
  // Set the shared tokens inside the shadow root, beyond the page's cascade.
  const tokens = styles.cssRules.item(0);
  if (tokens instanceof CSSStyleRule) tokens.selectorText = ':host > *';
  const overlay = createOverlay(
    mountOverlay(styles),
    comment,
    session,
    (reviews) => inspectPage(bootstrap, reviews),
    watchPage,
    {
      save: (target, context, value) =>
        saveComment(session, target, context, value),
      setInstruction: (instruction) => void session.setInstruction(instruction),
      send: (instruction) => void sendFeedback(session, bootstrap, instruction),
    },
  );
  listenForSelection(overlay.selecting, (selection) => {
    const api: PluginApi = {
      openComment: () => overlay.comment(selection, pageContext(bootstrap)),
    };
    comment.onSelect(api);
  });
}

const bootstrap = readBootstrap<OwnerBootstrap>();
if (bootstrap?.origin && bootstrap.page && bootstrap.revision) start(bootstrap);
