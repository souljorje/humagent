import type { MountContext, Plugin, Submission } from '@/plugin-api';
import { OWNER_KEY_STORAGE, type OwnerBootstrap } from '@/protocol/contracts';
import type { SavedReview } from '@/session';
import { signal } from '@/shared/signal';
import variables from '@/shared/styles/variables.css?inline';
import { ownerSession, type OwnerSession } from './core/session';
import { submissions, type Submissions } from './core/submissions';
import { changeInput, pluginApi } from './page/changes';
import { createPage, mountOverlay, pageContext, type Page } from './page/page';
import { pluginStyles } from './page/plugin-styles';
import type { Selection } from './page/targets';
import { reviewIngress, type ReviewIngress } from './reviews';
import { isDraftSelected } from './ui/composer';
import { createOverlay } from './ui/overlay';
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
  readonly bootstrap: OwnerBootstrap;
  readonly page: Page;
  readonly ingress: ReviewIngress;
  readonly submissions: Submissions;
}

type DraftLocation =
  | { readonly selection: Selection; readonly draft?: SavedReview }
  | { readonly key: string };

function saveDraft(
  { session, bootstrap, page, ingress }: Client,
  plugin: Plugin,
  input: Submission,
  location: DraftLocation,
) {
  const { selection, draft } = 'selection' in location ? location : {};
  if (
    selection &&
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
  const targets = selection?.captured ? [selection.target] : [];
  const summary = ingress.summarize(
    plugin,
    { ...input, changes, data },
    draft?.targets ?? targets,
    input.summary,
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
  if (selection && !selection.captured) return Promise.resolve(false);
  return session.saveDraft({
    ...('key' in location ? { key: location.key } : {}),
    review: {
      ...fields,
      changes,
      tool: plugin.id,
      targets,
      context: pageContext(bootstrap),
    },
  });
}

function mountContext(
  client: Client,
  plugin: Plugin,
  drafts: MountContext['drafts'],
): MountContext {
  return {
    api: pluginApi,
    document,
    drafts,
    submit: (read, { key, source }) =>
      client.submissions.submit(
        source ?? JSON.stringify([plugin.id, key]),
        async () => {
          const input = await read();
          if (!input) return;
          const { session } = client;
          while (session.busy()) await session.writing();
          const saved = await saveDraft(client, plugin, input, { key });
          if (!saved)
            throw new Error(session.error() || 'The draft could not be saved.');
          return true;
        },
      ),
  };
}

async function sendFeedback(
  client: Client,
  choiceFor: (id: string) => boolean | undefined,
  instruction: string | undefined,
) {
  const { session, submissions } = client;
  if (instruction !== undefined) {
    const saved = await submissions.flush(
      (ready) =>
        readyToSend(session, ready) && session.setInstruction(instruction),
    );
    if (!saved) return;
  }
  await submissions.flush((ready) => {
    if (readyToSend(session, ready)) return sendSelected(client, choiceFor);
  });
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

function readyToSend(session: OwnerSession, saved: boolean) {
  if (!saved) session.error.set('Resolve the form error before sending.');
  return saved;
}

export function start(bootstrap: OwnerBootstrap, tools: readonly Plugin[]) {
  const plugins = new Map(tools.map((plugin) => [plugin.id, plugin]));
  const ingress = reviewIngress(plugins);
  const drafts = Promise.withResolvers<readonly SavedReview[]>();
  const session = ownerSession(bootstrap.origin, ownerKey(), (snapshot) => {
    ingress.accept(snapshot);
    drafts.resolve(snapshot.session.pending);
  });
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
    submissions: submissions(),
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
        saveDraft(client, plugin, input, { selection, draft }),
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
  for (const plugin of plugins.values()) {
    if (!plugin.onMount) continue;
    const pending = drafts.promise.then((items) =>
      items
        .filter(
          (draft) =>
            draft.tool === plugin.id &&
            draft.context.page === bootstrap.page &&
            draft.context.revision === bootstrap.revision &&
            ingress.editable(draft),
        )
        .map(({ id, key, data }) => ({ id, key, data })),
    );
    plugin.onMount(mountContext(client, plugin, pending));
  }
}
