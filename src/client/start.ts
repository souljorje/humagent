import type {
  DraftInput,
  Plugin,
  PluginModule,
  SavedReview,
  Summary,
} from '@/plugin-api';
import { OWNER_KEY_STORAGE, type OwnerBootstrap } from '@/protocol/contracts';
import variables from '@/shared/styles/variables.css?inline';
import { ownerSession, type OwnerSession } from './core/session';
import { pluginApi } from './page/changes';
import {
  changeType,
  createPage,
  mountOverlay,
  pageContext,
  type Page,
} from './page/page';
import type { Selection } from './page/targets';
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

function summarize(plugin: Plugin, selection: Selection, input: DraftInput) {
  const items: Summary['items'][number][] = [];
  for (const change of input.changes ?? []) {
    const type = changeType(plugin, change.type);
    if (!type || change.target !== 0 || !type.validate(change.value)) return;
    items.push(
      type.describe({
        element: selection.element,
        target: selection.target,
        textNode: selection.textNode,
        value: change.value,
        oldValue: change.oldValue,
      }),
    );
  }
  const summary: Summary = {
    title: plugin.label,
    items,
    ...(input.comment ? { comment: input.comment } : {}),
  };
  return plugin.summary?.(input, summary) ?? summary;
}

async function saveDraft(
  session: OwnerSession,
  bootstrap: OwnerBootstrap,
  page: Page,
  plugin: Plugin,
  selection: Selection,
  input: DraftInput,
  draft?: SavedReview,
) {
  if (
    !page.matchesSelection(
      selection,
      draft?.context.revision ?? bootstrap.revision,
    )
  ) {
    session.error.set(
      'Target unavailable. Cancel this edit and inspect the page.',
    );
    return false;
  }
  const changes = input.changes ?? draft?.changes ?? [];
  const summary = summarize(plugin, selection, { ...input, changes });
  if (!summary) {
    session.error.set('Invalid change.');
    return false;
  }
  const fields = {
    summary,
    ...(input.data === undefined ? {} : { data: input.data }),
  };
  if (draft)
    return session.editDraft({
      id: draft.id,
      draftVersion: draft.draftVersion,
      patch: {
        ...fields,
        ...(input.changes ? { changes: input.changes } : {}),
      },
    });
  if (!selection.captured) return false;
  return session.saveDraft({
    review: {
      ...fields,
      changes,
      tool: plugin.id,
      targets: [selection.target],
      context: pageContext(bootstrap),
    },
  });
}

async function sendFeedback(
  session: OwnerSession,
  page: Page,
  choices: ReadonlyMap<string, boolean | undefined>,
  instruction: string | undefined,
) {
  if (instruction !== undefined && !(await session.setInstruction(instruction)))
    return;
  const view = session.snapshot()?.session;
  if (!view) return;
  const { resolution, missing } = page.lookup(view.pending, view.sent);
  const checked = view.pending.flatMap(({ id }) =>
    choices.has(id) && isDraftSelected(missing.has(id), choices.get(id))
      ? [id]
      : [],
  );
  if (!checked.length && !view.instruction.trim()) return;
  await session.send({ revision: resolution.revision, resolution, checked });
}

export function start(
  bootstrap: OwnerBootstrap,
  modules: readonly PluginModule[],
) {
  const tools = modules.map((plugin) =>
    typeof plugin === 'function' ? plugin(pluginApi) : plugin,
  );
  const plugins = new Map(tools.map((plugin) => [plugin.id, plugin]));
  const session = ownerSession(bootstrap.origin, ownerKey());
  const styles = new CSSStyleSheet();
  styles.replaceSync(variables + css);
  // Set the shared tokens inside the shadow root, beyond the page's cascade.
  const tokens = styles.cssRules.item(0);
  if (tokens instanceof CSSStyleRule) tokens.selectorText = ':host > *';
  const shadow = mountOverlay(styles);
  const page = createPage(bootstrap, plugins, () => overlay.render());
  const overlay = createOverlay(shadow, plugins, session, page, {
    save: (plugin, selection, input, draft) =>
      saveDraft(session, bootstrap, page, plugin, selection, input, draft),
    setInstruction: (instruction) => void session.setInstruction(instruction),
    send: (choices, instruction) =>
      void sendFeedback(session, page, choices, instruction),
    remove: (id) => void session.removeDraft(id),
  });
  page.listen(
    overlay.pluginFor,
    (plugin, selection) => {
      if (session.error() === TEXT_UNAVAILABLE) session.error.set('');
      overlay.open(plugin, selection);
    },
    () => session.error.set(TEXT_UNAVAILABLE),
  );
  for (const plugin of plugins.values()) plugin.onMount?.({ document });
}
