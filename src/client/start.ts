import type { DraftInput, Plugin } from '@/plugin-api';
import { OWNER_KEY_STORAGE, type OwnerBootstrap } from '@/protocol/contracts';
import type { SavedReview } from '@/session';
import { signal } from '@/shared/signal';

import { type OwnerSession, ownerSession } from './core/session';
import { type Submissions, submissions } from './core/submissions';
import { bindMarkedForms, FORM_TOOL } from './forms/marked';
import { changeInput } from './page/changes';
import { createPage, mountOverlay, type Page, pageContext } from './page/page';
import { pluginStyles } from './page/plugin-styles';
import type { Selection } from './page/targets';
import { pluginRegistry, type ReviewIngress, reviewIngress } from './reviews';
import { isDraftSelected } from './ui/composer';
import { createOverlay } from './ui/overlay';

import css from './ui/styles.css?inline';
import variables from '@/shared/styles/variables.css?inline';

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
  readonly bootstrap: OwnerBootstrap;
  readonly page: Page;
  readonly ingress: ReviewIngress;
  readonly submissions: Submissions;
}

function saveDraft(
  { session, bootstrap, page, ingress }: Client,
  plugin: Plugin,
  input: DraftInput,
  selection: Selection,
  draft?: SavedReview,
) {
  if (
    !page.resolveSelection(
      selection,
      draft?.context.revision ?? bootstrap.revision,
    )
  )
    throw new Error(
      'Target unavailable. Cancel this edit and inspect the page.',
    );
  const changes = input.changes ?? draft?.changes.map(changeInput) ?? [];
  const data = input.data === undefined ? draft?.data : input.data;
  const targets = selection.captured ? [selection.target] : [];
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
  if (!selection.captured) return Promise.resolve(false);
  return session.saveDraft({
    review: {
      ...fields,
      changes,
      tool: plugin.id,
      targets,
      context: pageContext(bootstrap),
    },
  });
}

function afterSaves<T>({ session, submissions }: Client, run: () => T) {
  return submissions.flush((saved) => {
    if (saved) return run();
    session.error.set('Resolve the form error before sending.');
    return false;
  });
}

async function sendFeedback(
  client: Client,
  choiceFor: (id: string) => boolean | undefined,
  instruction: string | undefined,
) {
  if (instruction !== undefined) {
    const saved = await afterSaves(client, () =>
      client.session.setInstruction(instruction),
    );
    if (!saved) return;
  }
  await afterSaves(client, () => sendSelected(client, choiceFor));
}

function sendSelected(
  { session, page }: Client,
  choiceFor: (id: string) => boolean | undefined,
) {
  const view = session.snapshot()?.session;
  if (!view) return;
  const { resolution, missing } = page.lookup(view.pending, view.sent);
  const checked = view.pending.flatMap(({ id }) =>
    isDraftSelected(missing.has(id), choiceFor(id)) ? [id] : [],
  );
  if (!checked.length && !view.instruction.trim()) return;
  return session.send({ revision: resolution.revision, resolution, checked });
}

export function start(bootstrap: OwnerBootstrap, tools: readonly Plugin[]) {
  const plugins = pluginRegistry(tools);
  const ingress = reviewIngress(plugins);
  const queue = submissions();
  const session: OwnerSession = ownerSession(
    bootstrap.origin,
    ownerKey(),
    (snapshot) => {
      ingress.accept(snapshot);
      if (!session.snapshot())
        restoreForms(
          snapshot.session.pending.filter(
            (draft) =>
              draft.tool === FORM_TOOL &&
              draft.context.page === bootstrap.page &&
              ingress.editable(draft),
          ),
        );
    },
  );
  const restoreForms = bindMarkedForms(session, queue, () =>
    pageContext(bootstrap),
  );
  const styles = new CSSStyleSheet();
  styles.replaceSync(variables + css);
  const sheets = pluginStyles(plugins.values());
  const shadow = mountOverlay([styles]);
  const page = createPage(bootstrap, ingress, sheets, () =>
    overlay.renderPage(),
  );
  const client: Client = {
    session,
    bootstrap,
    page,
    ingress,
    submissions: queue,
  };
  const sending = signal(false);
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
      setInstruction: (instruction) => void session.setInstruction(instruction),
      pending: () => client.submissions.pending() > 0,
      sending,
      async send(choiceFor, instruction) {
        if (sending()) return;
        sending.set(true);
        try {
          await sendFeedback(client, choiceFor, instruction);
        } finally {
          sending.set(false);
        }
      },
      remove: (id) => void session.removeDraft(id),
    },
  );
  page.listen(
    overlay.pluginFor,
    (plugin, selection) => {
      if (session.error() === TEXT_UNAVAILABLE) session.error.set('');
      overlay.open(plugin, selection);
    },
    () => session.error.set(TEXT_UNAVAILABLE),
  );
}
