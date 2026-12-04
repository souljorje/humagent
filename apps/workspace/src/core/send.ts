import type { OwnerInput } from '@humagent/contracts/operations';
import { OPERATION_EXPIRED } from '@humagent/shared';
import { createOperationId } from '@humagent/shared/operation-id';

import type { Page } from '#workspace/page/page';
import { effect, signal } from '#workspace/signal';

import type { DraftSaveQueue } from './draft-save-queue';
import {
  EXPIRED_INTENT,
  type OwnerSession,
  showWriteError,
  writeBlock,
} from './session';

const INSTRUCTION = Symbol('instruction');
const INSTRUCTION_DELAY_MS = 300;

export interface DraftAvailability {
  readonly missing: ReadonlySet<string>;
  readonly hidden: ReadonlySet<string>;
  readonly covered: ReadonlySet<string>;
  readonly otherPage: ReadonlySet<string>;
}

type SendState = 'Send' | 'Sending…' | 'Sent';
type SendIntent = OwnerInput<'send'>;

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
  flushing: boolean;
  timer?: ReturnType<typeof setTimeout>;
  sentTimer?: ReturnType<typeof setTimeout>;
  queuedEdit?: InstructionEdit;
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
  current: () => boolean,
) {
  const { session } = flow;
  try {
    await session.setInstruction(
      edit.value,
      () => current() && flow.edit() === edit,
    );
  } catch (cause) {
    if (flow.edit() === edit) {
      flow.status.set('Not saved');
      showWriteError(session, cause);
    }
    throw cause;
  }
  if (flow.edit() === edit) {
    flow.edit.set(undefined);
    flow.status.set('Saved.');
  }
}

function enqueueInstruction(flow: SendFlow, edit: InstructionEdit) {
  if (flow.queuedEdit === edit) return;
  flow.queuedEdit = edit;
  flow.queue
    .enqueue(
      INSTRUCTION,
      () => (current) => saveInstruction(flow, edit, current),
    )
    .then(() => {
      if (flow.queuedEdit === edit) flow.queuedEdit = undefined;
    });
}

function scheduleSave(flow: SendFlow) {
  clearTimeout(flow.timer);
  const edit = flow.edit();
  if (!edit || flow.status() || flow.state() === 'Sending…') return;
  flow.timer = setTimeout(
    () => enqueueInstruction(flow, edit),
    Math.max(0, edit.saveAt - performance.now()),
  );
}

function blocked(flow: SendFlow) {
  const { session } = flow;
  if (flow.state() === 'Sending…') return 'Send is in progress.';
  const reason = writeBlock(session);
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

async function sendReady(flow: SendFlow): Promise<SendIntent | undefined> {
  const { session, queue, formKeys, page } = flow;
  flow.flushing = true;
  const edit = flow.edit();
  if (edit) enqueueInstruction(flow, edit);
  try {
    await queue.flush();
  } finally {
    flow.flushing = false;
  }
  if ([...formKeys()].some((key) => queue.failure(key)))
    throw new Error('Resolve the form error before sending.');
  const instructionError = queue.failure(INSTRUCTION);
  if (instructionError) throw new Error(instructionError);
  if (flow.editorDirty())
    throw new Error('Save or cancel your review before sending.');
  const view = session.snapshot()?.artifact;
  if (!view) return;
  const { missing } = page.lookup(view.pending, view.sent);
  const checked = view.pending.flatMap(({ id, draftVersion: version }) =>
    sendable(id, missing) ? [{ id, version }] : [],
  );
  if (!checked.length && !view.instruction.trim()) return;
  return {
    operation: createOperationId(),
    revision: page.route.revision,
    page: page.route.address(),
    checked,
    instructionVersion: view.instructionVersion,
  };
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

function keepIntent(flow: SendFlow, id: string, input: SendIntent | undefined) {
  flow.uncertain.set(input);
  try {
    if (input) sessionStorage.setItem(intentKey(id), JSON.stringify(input));
    else sessionStorage.removeItem(intentKey(id));
  } catch {
    // The current page can still repeat this operation.
  }
}

async function deliver(flow: SendFlow) {
  const { state } = flow;
  if (blocked(flow)) return;
  clearTimeout(flow.timer);
  clearTimeout(flow.sentTimer);
  state.set('Sending…');
  try {
    const intent = flow.uncertain() ?? (await sendReady(flow));
    const artifact = flow.session.snapshot()?.artifact.id;
    if (!intent || !artifact) return;
    const reply = await flow.session.send(intent, (next) =>
      keepIntent(flow, artifact, next),
    );
    if (reply.status === OPERATION_EXPIRED) throw new Error(EXPIRED_INTENT);
    state.set('Sent');
    flow.sentTimer = setTimeout(() => state.set('Send'), 900);
  } catch (cause) {
    showWriteError(flow.session, cause);
  } finally {
    if (state() === 'Sending…') state.set('Send');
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
    flushing: false,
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
      const edit = {
        value,
        saveAt: performance.now() + INSTRUCTION_DELAY_MS,
      };
      flow.edit.set(edit);
      flow.status.set('');
      if (flow.flushing) enqueueInstruction(flow, edit);
      else scheduleSave(flow);
    },
    blocked: () => blocked(flow),
    send: () => deliver(flow),
  };
}

export type SendFlowView = ReturnType<typeof sendFlow>;
