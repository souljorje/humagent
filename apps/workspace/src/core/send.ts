import type { Input } from '@humagent/contracts/operations';

import type { Page } from '#workspace/page/page';
import { effect, signal } from '#workspace/signal';

import type { DraftSaveQueue } from './draft-save-queue';
import { type OwnerSession, writeBlock } from './session';

export interface DraftAvailability {
  readonly missing: ReadonlySet<string>;
  readonly hidden: ReadonlySet<string>;
  readonly covered: ReadonlySet<string>;
  readonly otherPage: ReadonlySet<string>;
}

type SendState = 'Send' | 'Sending…' | 'Sent';
type SendIntent = Input<'send'>;

interface InstructionEdit {
  readonly value: string;
  readonly saveAt: number;
}

interface SendFlow {
  readonly session: OwnerSession;
  readonly queue: DraftSaveQueue;
  readonly formKeys: () => ReadonlySet<string>;
  readonly page: Page;
  readonly editorDirty: () => boolean;
  /** The drafts that the latest page inspection did not find. */
  readonly missing: () => ReadonlySet<string>;
  readonly uncertain: ReturnType<typeof signal<SendIntent | undefined>>;
  readonly edit: ReturnType<typeof signal<InstructionEdit | undefined>>;
  readonly status: ReturnType<typeof signal<string>>;
  readonly state: ReturnType<typeof signal<SendState>>;
  timer?: ReturnType<typeof setTimeout>;
  sentTimer?: ReturnType<typeof setTimeout>;
  saving?: { readonly edit: InstructionEdit; readonly done: Promise<boolean> };
}

/** Send delivers each pending draft except those that the page did not find (the owner, 2026-12-02). */
const sendable = (id: string, missing: ReadonlySet<string>) => !missing.has(id);

function instruction(flow: SendFlow) {
  return (
    flow.edit()?.value ?? flow.session.snapshot()?.artifact.instruction ?? ''
  );
}

async function saveInstruction(
  flow: SendFlow,
  edit: InstructionEdit,
  automatic = false,
) {
  const { session } = flow;
  for (let active = session.writing(); active; active = session.writing())
    await active;
  if (flow.edit() !== edit || (automatic && flow.state() === 'Sending…'))
    return true;
  const saved =
    edit.value === (session.snapshot()?.artifact.instruction ?? '') ||
    (!writeBlock(session) && (await session.setInstruction(edit.value)));
  if (flow.edit() === edit) {
    if (saved) flow.edit.set(undefined);
    flow.status.set(saved ? 'Saved.' : 'Not saved');
  }
  return saved;
}

function autosave(flow: SendFlow, edit: InstructionEdit) {
  if (flow.saving || flow.state() === 'Sending…') return;
  const done = saveInstruction(flow, edit, true).finally(() => {
    flow.saving = undefined;
    if (flow.edit() !== edit && flow.state() !== 'Sending…') scheduleSave(flow);
  });
  flow.saving = { edit, done };
}

function scheduleSave(flow: SendFlow) {
  clearTimeout(flow.timer);
  const edit = flow.edit();
  if (!edit || flow.status()) return;
  flow.timer = setTimeout(
    () => autosave(flow, edit),
    Math.max(0, edit.saveAt - performance.now()),
  );
}

function blocked(flow: SendFlow) {
  const { session } = flow;
  if (flow.state() === 'Sending…') return 'Send is in progress.';
  const reason = writeBlock(
    session,
    !!flow.queue.pending() || !!flow.saving,
    !!flow.uncertain(),
  );
  if (reason) return reason;
  if (flow.uncertain()) return;
  if (
    !flow.queue.pending() &&
    !instruction(flow).trim() &&
    !session
      .snapshot()
      ?.artifact.pending.some(({ id }) => sendable(id, flow.missing()))
  )
    return 'Add a review or an instruction to send.';
}

function formError(flow: SendFlow) {
  flow.session.error.set('Resolve the form error before sending.');
  return false;
}

function sendReady(flow: SendFlow, saving?: SendFlow['saving']) {
  const { session, queue, formKeys, page } = flow;
  return queue.flush(formKeys, async (ok): Promise<boolean> => {
    if (!ok) return formError(flow);
    if (saving && !(await saving.done) && flow.edit() === saving.edit)
      return false;
    const edit = flow.edit();
    if (edit) return (await saveInstruction(flow, edit)) && sendReady(flow);
    if (flow.editorDirty()) {
      session.error.set('Save or cancel your review before sending.');
      return false;
    }
    const view = session.snapshot()?.artifact;
    if (!view) return false;
    const { missing } = page.lookup(view.pending, view.sent);
    const checked = view.pending.flatMap(({ id, draftVersion: version }) =>
      sendable(id, missing) ? [{ id, version }] : [],
    );
    if (!checked.length && !view.instruction.trim()) return false;
    return accept(flow, view.id, {
      operation: crypto.randomUUID(),
      revision: page.route.revision,
      checked,
      instructionVersion: view.instructionVersion,
    });
  });
}

function intentKey(id: string) {
  return 'humagent.send.' + id;
}

function readIntent(id: string) {
  try {
    const saved = sessionStorage.getItem(intentKey(id));
    return saved ? (JSON.parse(saved) as SendIntent) : undefined;
  } catch {
    return undefined;
  }
}

function accept(flow: SendFlow, id: string, input: SendIntent) {
  flow.uncertain.set(input);
  try {
    sessionStorage.setItem(intentKey(id), JSON.stringify(input));
  } catch {
    // The current page can still repeat this operation.
  }
  return flow.session.send(input, () => {
    flow.uncertain.set(undefined);
    try {
      sessionStorage.removeItem(intentKey(id));
    } catch {}
  });
}

async function deliver(flow: SendFlow) {
  const { state } = flow;
  if (blocked(flow)) return;
  clearTimeout(flow.timer);
  clearTimeout(flow.sentTimer);
  state.set('Sending…');
  let saved = false;
  try {
    const intent = flow.uncertain();
    const artifact = flow.session.snapshot()?.artifact.id;
    saved =
      intent && artifact
        ? await accept(flow, artifact, intent)
        : await sendReady(flow, flow.saving);
  } finally {
    state.set(saved ? 'Sent' : 'Send');
    if (saved) flow.sentTimer = setTimeout(() => state.set('Send'), 900);
    scheduleSave(flow);
  }
}

export function sendFlow(
  session: OwnerSession,
  queue: DraftSaveQueue,
  formKeys: () => ReadonlySet<string>,
  page: Page,
  editorDirty: () => boolean,
  missing: () => ReadonlySet<string>,
) {
  const flow: SendFlow = {
    session,
    queue,
    formKeys,
    page,
    editorDirty,
    missing,
    uncertain: signal(undefined),
    edit: signal(undefined),
    status: signal(''),
    state: signal('Send'),
  };
  let artifact: string | undefined;
  effect(() => {
    const id = session.snapshot()?.artifact.id;
    if (!id || artifact === id) return;
    artifact = id;
    flow.uncertain.set(readIntent(id));
  });
  return {
    instruction: () => instruction(flow),
    dirty: () => !!flow.edit(),
    status: flow.status,
    state: flow.state,
    uncertain: () => !!flow.uncertain(),
    edit(value: string) {
      flow.edit.set({ value, saveAt: performance.now() + 300 });
      flow.status.set('');
      scheduleSave(flow);
    },
    blocked: () => blocked(flow),
    send: () => deliver(flow),
  };
}

export type SendFlowView = ReturnType<typeof sendFlow>;
