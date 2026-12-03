import { effect } from '@/client/signal';
import type { DraftInput, Plugin } from '@/plugin-api';
import { OWNER_KEY_STORAGE, type OwnerBootstrap } from '@/protocol/contracts';
import type { SavedReview } from '@/session';

import { keyedSaves } from './core/keyed';
import { sendFlow } from './core/send';
import { type OwnerSession, ownerSession } from './core/session';
import { submissions } from './core/submissions';
import { bindPageForms } from './forms/page-form';
import { changeInput } from './page/changes';
import {
  createPage,
  mountOverlay,
  type Page,
  type SelectionContext,
  TARGET_UNAVAILABLE,
} from './page/page';
import { pluginStyles } from './page/plugin-styles';
import { pageRoute } from './page/route';
import { pluginRegistry, type ReviewIngress, reviewIngress } from './reviews';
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

interface Client {
  readonly session: OwnerSession;
  readonly page: Page;
  readonly ingress: ReviewIngress;
}

function saveDraft(
  { session, page, ingress }: Client,
  plugin: Plugin,
  input: DraftInput,
  selection: SelectionContext | undefined,
  draft?: SavedReview,
) {
  if (!selection || !page.resolveSelections(selection))
    throw new Error(TARGET_UNAVAILABLE);
  const { context, selections } = selection;
  const changes = input.changes ?? draft?.changes.map(changeInput) ?? [];
  const data = input.data === undefined ? draft?.data : input.data;
  const targets = selections.flatMap((selection) =>
    selection.captured ? [selection.target] : [],
  );
  const summary = ingress.summarize(
    plugin,
    { ...input, changes, data },
    draft?.targets ?? targets,
  );
  const fields = { summary, ...(data === undefined ? {} : { data }) };
  if (draft)
    return session.editDraft({
      id: draft.id,
      draftVersion: draft.draftVersion,
      patch: {
        ...fields,
        ...(input.changes ? { changes: input.changes } : {}),
      },
    });
  if (targets.length !== selections.length) return Promise.resolve(false);
  return session
    .saveDraft({
      review: {
        ...fields,
        changes,
        tool: plugin.id,
        targets,
        context,
      },
    })
    .then(() => true);
}

/** Start the client. */
export function start(bootstrap: OwnerBootstrap, tools: readonly Plugin[]) {
  const plugins = pluginRegistry(tools);
  const ingress = reviewIngress(plugins);
  const queue = submissions();
  const session: OwnerSession = ownerSession(
    bootstrap,
    ownerKey(),
    (snapshot) => {
      ingress.accept(snapshot);
      forms.accept(snapshot.session.pending);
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
  const client: Client = {
    session,
    page,
    ingress,
  };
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
      save: (plugin, selection, input, draft) =>
        saveDraft(client, plugin, input, selection, draft),
      feedback,
      delete: forms.deleteDraft,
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
