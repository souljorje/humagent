import {
  OWNER_KEY_STORAGE,
  type OwnerBootstrap,
} from '@humagent/contracts/wire';

import type { Plugin } from '#workspace/plugin-api';
import { effect } from '#workspace/signal';

import { draftSaveQueue } from './core/draft-save-queue';
import { keyedSaves } from './core/keyed';
import { sendFlow } from './core/send';
import { type OwnerSession, ownerSession } from './core/session';
import { bindPageForms } from './forms/page-form';
import { createPage, mountOverlay } from './page/page';
import { pluginStyles } from './page/plugin-styles';
import { pageRoute } from './page/route';
import { pluginRegistry, reviewIngress } from './reviews';
import { createOverlay } from './ui/overlay';

import variables from './ui/kit/variables.css?inline';
import css from './ui/styles.css?inline';

const TEXT_UNAVAILABLE = 'Selected text is unavailable in the source.';

function ownerKey() {
  try {
    return localStorage.getItem(OWNER_KEY_STORAGE);
  } catch {
    return null;
  }
}

/** Start the client. */
export function start(bootstrap: OwnerBootstrap, tools: readonly Plugin[]) {
  const plugins = pluginRegistry(tools);
  const ingress = reviewIngress(plugins);
  const queue = draftSaveQueue();
  const session: OwnerSession = ownerSession(
    bootstrap,
    ownerKey(),
    (snapshot) => {
      ingress.accept(snapshot);
      forms.accept(snapshot.artifact.pending);
    },
  );
  const route = pageRoute(bootstrap);
  const saves = keyedSaves(session, queue);
  const forms = bindPageForms(saves, route);
  const styles = new CSSStyleSheet();
  styles.replaceSync(variables + css);
  const sheets = pluginStyles(plugins.values());
  const shadow = mountOverlay([styles]);
  const page = createPage(
    route,
    ingress,
    sheets,
    () => overlay.renderPage(),
    (message) => session.error.set(message),
  );
  const feedback = sendFlow(
    session,
    queue,
    forms.keys,
    page,
    () => overlay.dirty(),
    () => overlay.missing(),
  );
  const overlay = createOverlay(
    shadow,
    plugins,
    session,
    page,
    ingress,
    sheets,
    {
      drafts: { session, page, ingress, saves, discard: forms.discard },
      feedback,
      retry: session.retry,
    },
  );
  page.listen(
    overlay.clickFor,
    (click, selection, context) => {
      if (session.error() === TEXT_UNAVAILABLE) session.error.set('');
      overlay.pick(click, selection, context);
    },
    () => session.error.set(TEXT_UNAVAILABLE),
    overlay.keyCommand,
  );
  page.trackPointer(overlay.movePointer);
  /** Input that leaving the page would lose. */
  const unsaved = () =>
    feedback.dirty() ||
    overlay.composing() ||
    overlay.dirty() ||
    forms.unfinished();
  let reloaded = false;
  // A changed file source reloads the page once no unsaved input remains.
  effect(() => {
    if (
      reloaded ||
      session.revision() === bootstrap.revision ||
      session.connection() === 'stopped' ||
      overlay.editing() ||
      feedback.state() === 'Sending…' ||
      unsaved()
    )
      return;
    reloaded = true;
    location.reload();
  });
  window.addEventListener('beforeunload', (event) => {
    if (!unsaved()) return;
    event.preventDefault();
    event.returnValue = true;
  });
}
