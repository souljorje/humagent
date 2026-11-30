import { test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  agentView,
  apply,
  createSession,
  deliveryView,
  draftSelection,
  expireIdle,
  migrateSession,
  ownerView,
  type Feedback,
  type PageResolution,
  type ReviewInput,
  type Role,
  type Session,
  type Write,
} from '@/session/index';
import { LIMITS } from '@/shared/limits';

const source = {
  kind: 'file',
  value: '/site/index.html',
  root: '/site',
  network: false,
} as const;
const context = {
  page: source.value,
  revision: 'r1',
  title: 'Page',
  viewport: { width: 1000, height: 700, zoom: 1 },
  sourceHints: [{ file: 'index.html', line: 4 }],
};
const target = {
  id: 'title',
  selector: 'h1',
  text: 'Before',
  point: { x: 4, y: 8 },
};
const comment: ReviewInput = {
  tool: 'comment',
  targets: [],
  changes: [],
  summary: { title: 'Comment', items: [], comment: 'General note' },
  context,
};
const edit: ReviewInput = {
  tool: 'custom-editor',
  targets: [target],
  changes: [
    {
      id: 'first',
      type: 'custom-text',
      target: 0,
      value: 'After',
      oldValue: 'Before',
    },
  ],
  summary: {
    title: 'Change the heading',
    items: [{ label: 'Text', value: 'After', oldValue: 'Before' }],
  },
  context,
  data: { privateToEditor: true },
};

function start() {
  return createSession({
    id: '360a2845-823f-437e-82c8-04b82047bd64',
    title: 'Index',
    source,
    sessionKey: 'owner-secret',
    createdAt: 100,
  });
}

type Operation<T = Write> = T extends Write ? Omit<T, 'role' | 'at'> : never;

function success(
  session: Session,
  operation: Operation,
  role: Role = 'owner',
  at = session.lastWriteAt + 1,
) {
  const result = apply(session, { ...operation, role, at });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function update(
  session: Session,
  operation: Operation,
  role?: Role,
  at?: number,
) {
  const result = success(session, operation, role, at);
  assert.ok(result.session);
  return result.session;
}

function save(session: Session, id: string, review = comment) {
  return update(session, { type: 'saveDraft', id, review });
}

function send(session: Session, id: string, checked: readonly string[] = []) {
  return update(session, { type: 'send', id, revision: 'r2', checked });
}

function take(session: Session, receipt: string) {
  const result = success(session, { type: 'take', receipt }, 'agent');
  assert.ok(result.session && result.delivery);
  return { session: result.session, delivery: result.delivery };
}

function refusal(
  session: Session,
  operation: Operation,
  code: string,
  role: Role = 'owner',
) {
  const result = apply(session, {
    ...operation,
    role,
    at: session.lastWriteAt + 1,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
}

test('save, edit, and remove drafts by ID while retaining their recorded context', () => {
  const marked = update(save(start(), 'general'), {
    type: 'saveDraft',
    id: 'targeted',
    review: edit,
    marker: { x: 4, y: 8 },
  });
  let session = save(marked, 'last');
  const initial = ownerView(session).pending[1];
  const summary = { ...edit.summary, comment: 'Keep the tag' };
  session = update(session, {
    type: 'editDraft',
    id: 'targeted',
    draftVersion: initial.draftVersion,
    patch: { summary },
  });
  assert.deepEqual(
    ownerView(session).pending.map(({ id }) => id),
    ['general', 'targeted', 'last'],
  );
  assert.deepEqual(ownerView(session).pending[0].targets, []);
  const edited = ownerView(session).pending[1];
  assert.deepEqual(edited, {
    ...initial,
    summary,
    draftVersion: initial.draftVersion + 1,
  });
  const replacement = {
    targets: [{ selector: 'h2' }],
    context: { page: '/site/details.html', revision: 'r3' },
  };
  session = update(session, {
    type: 'editDraft',
    id: 'targeted',
    draftVersion: edited.draftVersion,
    patch: replacement,
  });
  const replaced = ownerView(session).pending[1];
  assert.deepEqual(replaced, {
    ...edited,
    draftVersion: edited.draftVersion + 1,
    ...replacement,
  });
  session = update(session, {
    type: 'editDraft',
    id: 'targeted',
    draftVersion: replaced.draftVersion,
    patch: { targets: [], changes: [] },
  });
  const { marker, ...unmarked } = replaced;
  assert.deepEqual(marker, { x: 4, y: 8 });
  assert.deepEqual(ownerView(session).pending[1], {
    ...unmarked,
    draftVersion: replaced.draftVersion + 1,
    targets: [],
    changes: [],
  });
  session = update(session, { type: 'removeDraft', id: 'targeted' });
  assert.deepEqual(
    ownerView(session).pending.map(({ id }) => id),
    ['general', 'last'],
  );
  refusal(session, { type: 'removeDraft', id: 'targeted' }, 'NOT_FOUND');
  refusal(
    session,
    {
      type: 'editDraft',
      id: 'targeted',
      draftVersion: edited.draftVersion,
      patch: { summary },
    },
    'NOT_FOUND',
  );
});

test('replace a keyed draft in place and refuse edits from its previous version', () => {
  const review = { ...edit, tool: 'custom-form', data: { answer: 1 } };
  const operation = {
    type: 'saveDraft',
    id: 'form',
    key: 'answers',
    review,
  } as const;
  let session = update(start(), operation);
  const original = ownerView(session).pending[0];
  session = save(session, 'general');
  const replacementReview = {
    ...review,
    data: { answer: 2 },
    targets: [{ selector: 'h2' }],
    context: { ...context, revision: 'r2' },
  };
  const replacement = success(session, {
    ...operation,
    id: 'unused',
    review: replacementReview,
  });
  assert.equal(replacement.reviewId, 'form');
  assert.ok(replacement.session);
  session = update(replacement.session, {
    ...operation,
    id: 'other-key',
    key: 'elsewhere',
  });
  session = update(session, {
    ...operation,
    id: 'other-tool',
    review: { ...review, tool: 'other-form' },
  });
  const pending = ownerView(session).pending;
  assert.deepEqual(
    pending.map(({ id }) => id),
    ['form', 'general', 'other-key', 'other-tool'],
  );
  assert.deepEqual(pending[0].data, { answer: 2 });
  const before = structuredClone(session);
  refusal(
    session,
    {
      type: 'editDraft',
      id: original.id,
      draftVersion: original.draftVersion,
      patch: { changes: [{ ...review.changes[0], value: 'Stale edit' }] },
    },
    'STALE_DRAFT',
  );
  assert.deepEqual(session, before);
});

test('set, edit, clear, and send the owner instruction once', () => {
  let session = update(start(), {
    type: 'setInstruction',
    instruction: 'First',
  });
  assert.equal(ownerView(session).instruction, 'First');
  const limit = 'a'.repeat(LIMITS.instruction);
  session = update(session, { type: 'setInstruction', instruction: limit });
  assert.equal(ownerView(session).instruction, limit);
  refusal(
    session,
    { type: 'setInstruction', instruction: limit + 'a' },
    'INVALID_INPUT',
  );
  session = update(session, { type: 'setInstruction', instruction: '' });
  assert.equal(ownerView(session).instruction, '');

  const instruction = '  Apply the edits  ';
  session = update(session, { type: 'setInstruction', instruction });
  session = send(session, 'instruction-only');
  assert.deepEqual(session.feedback[0].reviewIds, []);
  assert.equal(session.feedback[0].instruction, instruction);
  assert.equal(ownerView(session).instruction, '');
  session = update(session, { type: 'setInstruction', instruction: '   ' });
  refusal(
    session,
    { type: 'send', id: 'empty', revision: 'r2', checked: [] },
    'EMPTY_SEND',
  );
  session = send(save(session, 'note'), 'reviews-only', ['note']);
  assert.equal(session.feedback[1].instruction, undefined);
  assert.equal(ownerView(session).instruction, '');
});

test('send only checked review IDs and refuse invalid selections atomically', () => {
  let session = save(save(save(start(), 'first'), 'unchecked'), 'last', edit);
  const unchecked = ownerView(session).pending[1];
  session = send(session, 'batch', ['last', 'first']);
  const view = ownerView(session);
  assert.deepEqual(view.pending, [unchecked]);
  assert.deepEqual(
    view.sent.map(({ id }) => id),
    ['first', 'last'],
  );
  assert.deepEqual(session.feedback[0].reviewIds, ['first', 'last']);
  assert.equal(session.reviews.length, 3);

  session = update(session, { type: 'setInstruction', instruction: 'Keep me' });
  const before = structuredClone(session);
  for (const checked of [
    ['unchecked', 'unknown'],
    ['unchecked', 'unchecked'],
    ['unchecked', 'first'],
  ])
    refusal(
      session,
      { type: 'send', id: 'invalid', revision: 'r2', checked },
      'INVALID_SELECTION',
    );
  assert.deepEqual(session, before);
  refusal(session, { type: 'removeDraft', id: 'first' }, 'NOT_FOUND');
  refusal(
    session,
    {
      type: 'editDraft',
      id: 'first',
      draftVersion: 1,
      patch: { summary: comment.summary },
    },
    'NOT_FOUND',
  );
});

test('advance only the change whose value changed and deliver changes in that order', () => {
  const first = { ...edit.changes[0], value: { text: 'First', weight: 1 } };
  const second = { ...first, id: 'second', value: 'Second' };
  let session = save(start(), 'changes', { ...edit, changes: [first, second] });
  session = save(session, 'later-draft', edit);
  const orders = () =>
    Object.fromEntries(
      ownerView(session).pending[0].changes.map(({ id, order }) => [id, order]),
    );
  const initial = orders();
  session = update(session, {
    type: 'editDraft',
    id: 'changes',
    draftVersion: ownerView(session).pending[0].draftVersion,
    patch: {
      changes: [
        second,
        { ...first, value: { weight: 1, text: 'First' }, oldValue: 'Earlier' },
      ],
    },
  });
  assert.deepEqual(orders(), initial);
  session = update(session, {
    type: 'editDraft',
    id: 'changes',
    draftVersion: ownerView(session).pending[0].draftVersion,
    patch: { changes: [{ ...first, value: 'Latest' }, second] },
  });
  assert.equal(orders().second, initial.second);
  assert.ok(orders().first > initial.second);
  session = save(session, 'unchecked', edit);
  session = send(session, 'first-batch', ['changes']);
  session = send(session, 'second-batch', ['later-draft']);
  const { delivery } = take(session, 'receipt');
  const [changed, later] = delivery.feedback.flatMap(({ reviews }) => reviews);
  assert.deepEqual(
    changed.changes.map(({ id, value, order }) => [id, value, order]),
    [
      ['second', 'Second', 2],
      ['first', 'Latest', 4],
    ],
  );
  assert.equal(later.changes[0].order, 3);
  assert.equal(Object.hasOwn(delivery, 'changeOrder'), false);
});

test('default missing targets off only on their own page and honor explicit checks across revisions', () => {
  let session = save(start(), 'missing', {
    ...edit,
    targets: [target, { selector: 'h2' }, { selector: 'h3' }],
  });
  const remote = {
    ...edit,
    context: { ...context, page: '/site/other.html', revision: 'old' },
  };
  const keyed = {
    type: 'saveDraft',
    id: 'resolved',
    key: 'form',
    review: edit,
  } as const;
  session = save(update(save(session, 'off-page', remote), keyed), 'general');
  const [missing, offPage, resolved, general] = ownerView(session).pending;
  const resolution: PageResolution = {
    page: context.page,
    revision: 'r6',
    reviews: {
      missing: {
        revision: context.revision,
        targets: [
          { target: { ...target }, found: true },
          { target: { selector: 'h2' }, found: false },
        ],
      },
      'off-page': { revision: 'old', targets: [{ target, found: false }] },
      resolved: {
        revision: context.revision,
        targets: [{ target, found: true }],
      },
    },
  };
  assert.deepEqual(draftSelection(missing, resolution), {
    checked: false,
    missing: true,
  });
  assert.deepEqual(draftSelection(missing, resolution, true), {
    checked: true,
    missing: true,
  });
  assert.deepEqual(draftSelection(offPage, resolution), {
    checked: true,
    missing: false,
  });
  assert.deepEqual(draftSelection(offPage, resolution, false), {
    checked: false,
    missing: false,
  });
  assert.deepEqual(draftSelection(resolved, resolution), {
    checked: true,
    missing: false,
  });
  assert.deepEqual(draftSelection(general, resolution), {
    checked: true,
    missing: false,
  });
  assert.deepEqual(draftSelection(resolved, { ...resolution, reviews: {} }), {
    checked: false,
    missing: true,
  });
  const newTarget = { selector: 'h2' };
  const newContext = { ...context, revision: 'r5' };
  session = update(session, {
    ...keyed,
    id: 'unused',
    review: { ...edit, targets: [newTarget], context: newContext },
  });
  const replacement = ownerView(session).pending[2];
  assert.equal(replacement.id, resolved.id);
  const current = {
    revision: newContext.revision,
    targets: [{ target: newTarget, found: true }],
  };
  for (const stale of [
    resolution.reviews.resolved,
    {
      revision: context.revision,
      targets: [{ target: newTarget, found: false }],
    },
    { ...current, targets: [{ target, found: false }] },
  ]) {
    assert.deepEqual(
      draftSelection(replacement, {
        ...resolution,
        reviews: { resolved: stale },
      }),
      { checked: false, missing: true },
    );
    const sent = update(session, {
      type: 'send',
      id: 'stale-draft-lookup',
      revision: 'r6',
      checked: [replacement.id],
      resolution: { ...resolution, reviews: { resolved: stale } },
    });
    assert.deepEqual(ownerView(sent).sent[0].targets, [newTarget]);
  }
  assert.deepEqual(
    draftSelection(replacement, {
      ...resolution,
      reviews: { resolved: current },
    }),
    { checked: true, missing: false },
  );
  const choice = draftSelection(replacement, resolution, true);
  assert.deepEqual(choice, { checked: true, missing: true });

  const staleSend = update(session, {
    type: 'send',
    id: 'stale-lookup',
    revision: 'r6',
    checked: ['missing', 'off-page'],
    resolution: { ...resolution, revision: 'r1' },
  });
  const staleReviews = take(staleSend, 'stale-receipt').delivery.feedback[0]
    .reviews;
  assert.deepEqual(staleReviews[0].context, context);
  assert.deepEqual(staleReviews[0].targets, missing.targets);
  assert.deepEqual(staleReviews[1].context, remote.context);
  assert.deepEqual(staleReviews[1].targets, remote.targets);

  for (const unresolved of [undefined, { ...resolution, reviews: {} }]) {
    const sent = update(session, {
      type: 'send',
      id: 'unknown-lookup',
      revision: 'r6',
      checked: ['missing'],
      ...(unresolved === undefined ? {} : { resolution: unresolved }),
    });
    assert.deepEqual(ownerView(sent).sent[0].targets, missing.targets);
  }

  session = update(session, {
    type: 'send',
    id: 'batch',
    revision: 'r6',
    checked: ['missing', 'off-page', replacement.id],
    resolution,
  });
  const { delivery } = take(session, 'receipt');
  const { reviews, revision } = delivery.feedback[0];
  assert.equal(revision, 'r6');
  assert.deepEqual(reviews[0].context, context);
  assert.deepEqual(reviews[0].targets, [
    target,
    { selector: 'h2', found: false },
    { selector: 'h3' },
  ]);
  assert.deepEqual(reviews[1].context, remote.context);
  assert.deepEqual(reviews[1].targets, remote.targets);
  assert.deepEqual(reviews[2].context, newContext);
  assert.deepEqual(reviews[2].targets, [newTarget]);
  assert.deepEqual(
    ownerView(session).pending.map(({ id }) => id),
    ['general'],
  );
});

test('take the oldest unfinished feedback up to the receipt limit and deliver it again on the next take', () => {
  const form = {
    ...comment,
    tool: 'survey',
    targets: [target],
    data: { opaque: [false, null] },
  };
  let session = save(start(), 'change', edit);
  session = update(session, {
    type: 'saveDraft',
    id: 'form',
    key: 'answer',
    review: form,
    local: { private: true },
  });
  session = update(session, {
    type: 'setInstruction',
    instruction: 'Apply both',
  });
  session = send(session, 'first', ['change', 'form']);
  for (let index = 1; index <= LIMITS.feedbackPerReceipt; index++) {
    session = update(session, {
      type: 'setInstruction',
      instruction: `Instruction ${index}`,
    });
    session = send(session, `batch-${index}`);
  }

  const first = take(session, 'first-receipt');
  const { feedback } = first.delivery;
  const expected = session.feedback
    .slice(0, LIMITS.feedbackPerReceipt)
    .map(({ id }) => id);
  assert.deepEqual(
    feedback.map(({ id }) => id),
    expected,
  );
  assert.equal(first.delivery.receipt, 'first-receipt');
  assert.deepEqual(first.delivery.source, {
    kind: 'file',
    value: source.value,
  });
  assert.deepEqual(feedback[0], {
    id: 'first',
    revision: 'r2',
    instruction: 'Apply both',
    deliveries: 1,
    reviews: [
      {
        id: 'change',
        tool: edit.tool,
        targets: edit.targets,
        changes: [{ ...edit.changes[0], order: 1 }],
        summary: edit.summary,
        context,
      },
      { ...form, id: 'form' },
    ],
  });
  const retry = take(first.session, 'next-receipt');
  assert.deepEqual(
    retry.delivery.feedback.map(({ id }) => id),
    expected,
  );
  assert.ok(
    retry.delivery.feedback.every(({ deliveries }) => deliveries === 2),
  );
  assert.equal(retry.session.feedback.at(-1)?.deliveries, 0);
});

test('complete exactly the current receipt, even if more feedback was sent after take', () => {
  const sent = send(save(start(), 'first', edit), 'batch-one', ['first']);
  const first = take(sent, 'superseded');
  const second = take(first.session, 'current');
  let session = send(save(second.session, 'second'), 'batch-two', ['second']);
  session = save(session, 'pending');

  refusal(
    session,
    { type: 'complete', receipt: 'superseded' },
    'STALE_RECEIPT',
    'agent',
  );
  refusal(
    session,
    { type: 'complete', receipt: 'unknown' },
    'STALE_RECEIPT',
    'agent',
  );
  session = update(session, { type: 'complete', receipt: 'current' }, 'agent');
  assert.deepEqual(session.completedReceipts, ['current']);
  assert.deepEqual(
    session.feedback.map(({ id }) => id),
    ['batch-two'],
  );
  assert.deepEqual(
    session.reviews.map(({ id }) => id),
    ['second', 'pending'],
  );
  assert.equal(session.receipt, undefined);
  assert.strictEqual(
    update(session, { type: 'complete', receipt: 'current' }, 'agent'),
    session,
  );

  session = take(session, 'third').session;
  assert.strictEqual(
    update(session, { type: 'complete', receipt: 'current' }, 'agent'),
    session,
  );
  refusal(
    session,
    { type: 'complete', receipt: 'superseded' },
    'STALE_RECEIPT',
    'agent',
  );
  refusal(
    session,
    { type: 'take', receipt: 'current' },
    'INVALID_INPUT',
    'agent',
  );
  refusal(
    session,
    { type: 'take', receipt: 'superseded' },
    'INVALID_INPUT',
    'agent',
  );
  assert.deepEqual(session.receipt?.feedbackIds, ['batch-two']);
});

test('end deletes sessions without unfinished feedback and requires draft discard confirmation', () => {
  const empty = start();
  const drafts = save(empty, 'draft');
  for (const role of ['owner', 'agent'] as const) {
    assert.equal(success(empty, { type: 'end' }, role).session, null);
    refusal(drafts, { type: 'end' }, 'DISCARD_REQUIRED', role);
    refusal(drafts, { type: 'end', discard: false }, 'DISCARD_REQUIRED', role);
    assert.equal(
      success(drafts, { type: 'end', discard: true }, role).session,
      null,
    );
  }
});

test('end discards drafts and keeps unfinished feedback through its final completion', () => {
  const sent = send(save(start(), 'first'), 'first-batch', ['first']);
  let session = take(sent, 'first-receipt').session;
  session = send(save(session, 'second'), 'second-batch', ['second']);
  session = save(session, 'draft');
  session = update(session, { type: 'setInstruction', instruction: 'Unsent' });
  const before = structuredClone(session);
  refusal(session, { type: 'end' }, 'DISCARD_REQUIRED', 'agent');
  assert.deepEqual(session, before);

  session = update(session, { type: 'end', discard: true }, 'agent');
  assert.equal(session.ended, true);
  assert.equal(session.instruction, '');
  assert.deepEqual(session.feedback, before.feedback);
  assert.deepEqual(session.receipt, before.receipt);
  assert.deepEqual(ownerView(session).pending, []);
  assert.deepEqual(session.reviews, before.reviews.slice(0, 2));
  for (const operation of [
    { type: 'saveDraft', id: 'new', review: comment },
    { type: 'editDraft', id: 'draft', draftVersion: 1, patch: {} },
    { type: 'removeDraft', id: 'draft' },
    { type: 'setInstruction', instruction: 'New' },
    { type: 'send', id: 'third-batch', revision: 'r2', checked: [] },
  ] satisfies Operation[])
    refusal(session, operation, 'ENDED');

  session = update(
    session,
    { type: 'complete', receipt: 'first-receipt' },
    'agent',
  );
  assert.equal(session.ended, true);
  assert.deepEqual(session.feedback, before.feedback.slice(1));
  assert.deepEqual(session.reviews, before.reviews.slice(1, 2));
  const taken = take(session, 'final-receipt');
  assert.deepEqual(
    taken.delivery.feedback.map(({ id }) => id),
    ['second-batch'],
  );
  assert.equal(
    success(
      taken.session,
      { type: 'complete', receipt: 'final-receipt' },
      'agent',
    ).session,
    null,
  );
});

test('version starts at zero and advances only on committed writes', () => {
  const initial = start();
  assert.equal(initial.version, 0);
  const saved = save(initial, 'draft');
  const removed = update(saved, { type: 'removeDraft', id: 'draft' });
  assert.deepEqual(
    [initial.version, saved.version, removed.version],
    [0, 1, 2],
  );
  refusal(removed, { type: 'removeDraft', id: 'draft' }, 'NOT_FOUND');
  for (const operation of [
    { type: 'take', receipt: 'unused' },
    { type: 'clean' },
  ] satisfies Operation[]) {
    assert.strictEqual(update(removed, operation, 'agent'), removed);
  }
  assert.equal(removed.version, 2);
  assert.equal(save(removed, 'another').version, 3);
  assert.equal(success(removed, { type: 'end' }).session, null);
});

test('expire empty sessions at three days since their last write and clean only ended sessions', () => {
  const draft = save(start(), 'draft');
  const cleared = update(
    draft,
    { type: 'removeDraft', id: 'draft' },
    'owner',
    500,
  );
  const threeDays = 3 * 24 * 60 * 60 * 1000;
  const threshold = 500 + threeDays;
  assert.equal(agentView(cleared, true).agent, 'connected');
  assert.strictEqual(
    update(cleared, { type: 'take', receipt: 'unused' }, 'agent', threshold),
    cleared,
  );
  assert.strictEqual(expireIdle(cleared, threshold - 1), cleared);
  assert.equal(expireIdle(cleared, threshold), null);

  const instruction = update(start(), {
    type: 'setInstruction',
    instruction: 'Pending',
  });
  const queued = send(draft, 'batch', ['draft']);
  const delivered = take(queued, 'receipt').session;
  for (const session of [draft, instruction, queued, delivered]) {
    assert.strictEqual(expireIdle(session, threshold), session);
    assert.strictEqual(
      success(session, { type: 'clean' }, 'agent').session,
      session,
    );
  }
  const completed = update(
    delivered,
    { type: 'complete', receipt: 'receipt' },
    'agent',
  );
  assert.equal(expireIdle(completed, completed.lastWriteAt + threeDays), null);
  assert.equal(
    success({ ...queued, ended: true }, { type: 'clean' }, 'agent').session,
    null,
  );
});

test('show active input and preview data to the owner and status to the agent', () => {
  const draftFields = {
    key: 'form',
    marker: { x: 1, y: 2 },
    local: 'draft-private',
  };
  let session = update(start(), {
    type: 'saveDraft',
    id: 'preview',
    review: edit,
    ...draftFields,
  });
  assert.equal(agentView(session).agent, 'idle');
  session = send(session, 'preview-batch', ['preview']);
  session = save(session, 'unsent');
  session = update(session, {
    type: 'setInstruction',
    instruction: 'unsent instruction',
  });
  const owner = ownerView(session);
  const status = agentView(session, true);
  assert.equal(owner.pending[0].id, 'unsent');
  assert.equal(owner.instruction, 'unsent instruction');
  assert.deepEqual(owner.sent[0], {
    ...edit,
    ...draftFields,
    id: 'preview',
    draftVersion: 1,
    changes: [{ ...edit.changes[0], order: 1 }],
  });
  assert.equal(status.pending[0].id, 'unsent');
  assert.equal(status.instruction, owner.instruction);
  assert.equal(status.sent[0].status, 'queued');
  assert.equal(status.agent, 'sent');

  const taken = take(session, 'receipt');
  assert.deepEqual(taken.session.receipt, {
    id: 'receipt',
    feedbackIds: ['preview-batch'],
  });
  assert.equal(agentView(taken.session).agent, 'sent');
  assert.equal(agentView(taken.session, false, true).agent, 'working');
  assert.equal(agentView(taken.session).sent[0].status, 'delivered');
  assert.deepEqual(
    taken.delivery.feedback.flatMap(({ reviews }) =>
      reviews.map(({ id }) => id),
    ),
    ['preview'],
  );
  const output = JSON.stringify([owner, status, taken.delivery]);
  assert.ok(!output.includes('owner-secret'));
  assert.ok(!output.includes('sessionKey'));
  const delivery = JSON.stringify(taken.delivery);
  for (const privateField of [
    '"key"',
    '"draftVersion"',
    '"marker"',
    '"local"',
    'draft-private',
    'unsent',
  ]) {
    assert.ok(!delivery.includes(privateField));
  }
  session = update(
    taken.session,
    { type: 'complete', receipt: 'receipt' },
    'agent',
  );
  assert.deepEqual(ownerView(session).sent, []);
  assert.deepEqual(agentView(session).sent, []);
  assert.equal(deliveryView(session), undefined);
  assert.ok(!JSON.stringify(agentView(session)).includes('preview-batch'));
});

test('migrate format 5 and 4 with legacy edits, pending data, and receipt membership intact', () => {
  const legacyTarget = {
    id: 'title',
    selector: 'h1',
    text: 'Original',
    textNode: 2,
    url: context.page,
    anchor: { quote: 'Original', prefix: 'A' },
    coordinates: { x: 4, y: 8, space: 'element' },
  };
  const legacyEdit = {
    kind: 'edit',
    data: { before: 'Original', after: 'Replacement', extra: 'Unused' },
    target: legacyTarget,
    comment: 'Change wording',
  };
  const targetlessEdit = { kind: 'edit', data: legacyEdit.data };
  const createdAt = '2026-11-30T10:00:00.000Z';
  const marker = { x: 0, y: 13 };
  const local = { caption: 'Private marker caption' };
  const pendingId = 'a67f9a81-b1a9-4130-9ca9-a7839deb3f13';
  const legacyData = { note: null, answers: [true, 2] };
  const customTarget = { selector: 'p', anchor: { offset: 1 } };
  const pagePath = '/details.html?preview=1';
  const legacyComment = { kind: 'comment', comment: 'Comment on details' };
  for (const format of [5, 4] as const) {
    const id = format === 5 ? start().id : 'c26c5466e3f2';
    const file = JSON.parse(
      JSON.stringify({
        format,
        session: {
          id,
          title: 'Index',
          source,
          sessionKey: 'legacy-secret',
          revision: 'r8',
          pagePath,
          ended: false,
          createdAt,
          pending: [
            {
              review: { ...legacyEdit, id: pendingId },
              revision: 'r6',
              key: 'edit-form',
              ...(format === 5
                ? { marker, local }
                : { local: { marker, ...local } }),
            },
            {
              review: {
                id: 'legacy-form',
                kind: 'unknown-tool',
                data: legacyData,
                target: customTarget,
              },
              revision: 'r7',
              ...(format === 4 ? { local: { marker } } : {}),
            },
            {
              review: { ...legacyComment, id: 'pending-comment' },
              revision: 'r8',
            },
            {
              review: { ...targetlessEdit, id: 'pending-targetless-edit' },
              revision: 'r8',
            },
          ],
          instruction: 'Saved instruction',
          feedback: [
            {
              id: 'old-feedback',
              status: 'completed',
              deliveries: 1,
              revision: 'r1',
              reviews: [
                {
                  ...legacyEdit,
                  id: 'cleared-review',
                  comment: 'Already completed',
                },
              ],
            },
            {
              id: 'sent-feedback',
              status: 'delivered',
              deliveries: 1,
              revision: 'r8',
              instruction: 'Outstanding instruction',
              reviews: [
                { ...legacyEdit, id: 'sent-edit' },
                { ...legacyComment, id: 'sent-comment' },
                { ...targetlessEdit, id: 'sent-targetless-edit' },
              ],
            },
          ],
          delivery: {
            receipt: 'outstanding',
            feedbackIds: ['sent-feedback'],
            started: true,
          },
          completed: ['already-completed'],
        },
      }),
    );
    const before = structuredClone(file);
    const externalTime = Date.parse(createdAt) + 400;
    let session = migrateSession(file, format === 4 ? externalTime : undefined);
    assert.deepEqual(file, before);
    assert.equal(session.id, id);
    assert.equal(session.version, 0);
    assert.equal(session.sessionKey, 'legacy-secret');
    assert.equal(session.pagePath, pagePath);
    assert.equal(
      session.lastWriteAt,
      format === 4 ? externalTime : Date.parse(createdAt),
    );
    assert.deepEqual(session.receipt, {
      id: 'outstanding',
      feedbackIds: ['sent-feedback'],
    });
    assert.deepEqual(session.completedReceipts, ['already-completed']);
    assert.deepEqual(
      session.feedback.map(({ id }) => id),
      ['sent-feedback'],
    );
    assert.deepEqual(
      session.reviews.map(({ id }) => id),
      [
        'sent-edit',
        'sent-comment',
        'sent-targetless-edit',
        pendingId,
        'legacy-form',
        'pending-comment',
        'pending-targetless-edit',
      ],
    );
    assert.ok(!JSON.stringify(session).includes('Already completed'));

    const owner = ownerView(session);
    assert.equal(owner.instruction, 'Saved instruction');
    assert.equal(owner.pending[0].key, 'edit-form');
    assert.deepEqual(owner.pending[0].marker, marker);
    assert.deepEqual(owner.pending[0].local, local);
    assert.deepEqual(owner.pending[1].data, legacyData);
    assert.deepEqual(owner.pending[1].context, {
      page: source.value,
      revision: 'r7',
    });
    const detailsContext = { page: '/site/details.html', revision: 'r8' };
    assert.deepEqual(owner.pending[2].context, detailsContext);
    if (format === 4) {
      assert.deepEqual(owner.pending[1].marker, marker);
      assert.equal(owner.pending[1].local, undefined);
    }
    const delivery = deliveryView(session);
    assert.ok(delivery);
    const sent = delivery.feedback[0].reviews[0];
    assert.deepEqual(delivery.feedback[0].reviews[1].context, detailsContext);
    const app = migrateSession({
      ...file,
      session: {
        ...file.session,
        source: {
          kind: 'url',
          value: 'http://127.0.0.1:4170/index.html',
          network: true,
        },
      },
    });
    assert.deepEqual(ownerView(app).pending[2].context, {
      page: 'http://127.0.0.1:4170' + pagePath,
      revision: 'r8',
    });
    for (const { review, revision } of [
      { review: owner.pending[0], revision: 'r6' },
      { review: sent, revision: 'r8' },
    ]) {
      assert.equal(review.tool, 'text-edit');
      assert.equal(Object.hasOwn(review, 'data'), false);
      assert.deepEqual(review.targets, [legacyTarget]);
      assert.deepEqual(review.context, { page: context.page, revision });
      assert.partialDeepStrictEqual(review.changes, [
        { type: 'text', target: 0, value: 'Replacement', oldValue: 'Original' },
      ]);
      assert.deepEqual(review.summary, {
        title: 'Text edit',
        comment: 'Change wording',
        items: [{ label: 'Text', value: 'Replacement', oldValue: 'Original' }],
      });
    }
    for (const review of [owner.pending[3], delivery.feedback[0].reviews[2]]) {
      assert.equal(review.tool, 'text-edit');
      assert.deepEqual(review.targets, []);
      assert.deepEqual(review.changes, []);
      assert.deepEqual(review.data, {
        before: 'Original',
        after: 'Replacement',
      });
      assert.deepEqual(review.context, detailsContext);
    }
    assert.equal(agentView(session).agent, 'sent');
    assert.strictEqual(
      update(
        session,
        { type: 'complete', receipt: 'already-completed' },
        'agent',
      ),
      session,
    );
    session = update(
      session,
      { type: 'complete', receipt: 'outstanding' },
      'agent',
    );
    assert.equal(session.version, 1);
    assert.deepEqual(ownerView(session).pending, owner.pending);
    assert.deepEqual(session.feedback, []);
    assert.deepEqual(session.completedReceipts, [
      'already-completed',
      'outstanding',
    ]);
    assert.strictEqual(
      update(session, { type: 'complete', receipt: 'outstanding' }, 'agent'),
      session,
    );
    const customDraft = ownerView(session).pending[1];
    const summary = {
      ...customDraft.summary,
      comment: 'Keep the legacy locator',
    };
    const editDraft = {
      type: 'editDraft',
      id: customDraft.id,
      draftVersion: customDraft.draftVersion,
    } as const;
    refusal(
      session,
      { ...editDraft, patch: { targets: [customTarget] } },
      'INVALID_INPUT',
    );
    session = update(session, { ...editDraft, patch: { summary } });
    assert.deepEqual(ownerView(session).pending[1], {
      ...customDraft,
      targets: [customTarget],
      draftVersion: customDraft.draftVersion + 1,
      summary,
    });

    const ended = migrateSession({
      ...file,
      session: {
        ...file.session,
        ended: true,
        feedback: [
          ...file.session.feedback,
          {
            id: 'queued-feedback',
            status: 'queued',
            deliveries: 0,
            revision: 'r8',
            instruction: 'Queued instruction',
            reviews: [],
          },
        ],
      },
    });
    assert.equal(success(ended, { type: 'clean' }, 'agent').session, null);
    const partial = update(
      ended,
      { type: 'complete', receipt: 'outstanding' },
      'agent',
    );
    assert.equal(partial.ended, true);
    const taken = take(partial, 'final-receipt');
    assert.deepEqual(
      taken.delivery.feedback.map(({ id }) => id),
      ['queued-feedback'],
    );
    assert.equal(
      success(
        taken.session,
        { type: 'complete', receipt: 'final-receipt' },
        'agent',
      ).session,
      null,
    );
  }
});

test('apply is deterministic, preserves its inputs, and refuses writes outside role permissions', () => {
  const session = save(start(), 'existing');
  const write = {
    type: 'saveDraft',
    id: 'draft',
    review: edit,
    role: 'owner',
    at: 110,
  } as const;
  const refused = { ...write, role: 'agent' } as const;
  const initial = structuredClone({ session, write, refused });
  assert.deepEqual(apply(session, write), apply(session, write));
  assert.equal(apply(session, write).ok, true);
  assert.deepEqual(apply(session, refused), apply(session, refused));
  assert.equal(apply(session, refused).ok, false);
  assert.deepEqual({ session, write, refused }, initial);

  for (const operation of [
    write,
    {
      type: 'editDraft',
      id: 'existing',
      draftVersion: 1,
      patch: { summary: edit.summary },
    },
    { type: 'removeDraft', id: 'existing' },
    { type: 'setInstruction', instruction: 'Agent instruction' },
    { type: 'send', id: 'batch', revision: 'r2', checked: ['existing'] },
  ] satisfies Operation[])
    refusal(session, operation, 'FORBIDDEN', 'agent');
  for (const operation of [
    { type: 'take', receipt: 'receipt' },
    { type: 'complete', receipt: 'receipt' },
    { type: 'clean' },
  ] satisfies Operation[])
    refusal(session, operation, 'FORBIDDEN');
});

test('refuse invalid envelopes and enforce draft and feedback counts', () => {
  for (const review of [
    { ...comment, tool: 'Not a Tool' },
    { ...comment, extra: 'outside the envelope' },
    {
      ...comment,
      summary: { ...comment.summary, comment: 'x'.repeat(LIMITS.comment + 1) },
    },
    { ...comment, summary: { title: 'Empty', items: [], comment: ' ' } },
    { ...edit, changes: [{ ...edit.changes[0], target: 1 }] },
    { ...edit, changes: [edit.changes[0], edit.changes[0]] },
    { ...edit, targets: [{ ...target, found: false }] },
    { ...edit, data: { amount: Infinity } },
  ] as ReviewInput[])
    refusal(start(), { type: 'saveDraft', id: 'bad', review }, 'INVALID_INPUT');

  const keyed = {
    type: 'saveDraft',
    id: 'keyed',
    key: 'key',
    review: edit,
  } as const;
  let session = update(start(), keyed);
  for (let index = 1; index < LIMITS.pending; index++)
    session = save(session, `draft-${index}`);
  refusal(
    session,
    { type: 'saveDraft', id: 'over-limit', review: comment },
    'SESSION_FULL',
  );
  assert.equal(
    ownerView(update(session, keyed)).pending.length,
    LIMITS.pending,
  );

  const full = update(start(), {
    type: 'setInstruction',
    instruction: 'Still pending',
  });
  const feedback = Array.from(
    { length: LIMITS.feedback },
    (_, index): Feedback => ({
      id: `batch-${index}`,
      revision: 'r1',
      instruction: 'Previously sent',
      reviewIds: [],
      deliveries: 0,
    }),
  );
  refusal(
    { ...full, feedback },
    { type: 'send', id: 'overflow', revision: 'r2', checked: [] },
    'SESSION_FULL',
  );
});
