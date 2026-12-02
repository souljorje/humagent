import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { apply, createSession } from '../src/session';
import { sampleReview } from './fixtures';

test('direct session writes preserve the captured targets and context of a draft', () => {
  const review = sampleReview('page.html');
  const session = createSession({
    id: 'session',
    title: 'Page',
    createdAt: 0,
    sessionKey: 'key',
    source: { kind: 'file', value: review.context.page, network: false },
  });
  const saved = apply(session, {
    role: 'owner',
    type: 'saveDraft',
    id: 'draft',
    review,
    at: 1,
  });
  assert.ok(saved.ok && saved.session);
  const before = structuredClone(saved.session);
  const edit = {
    role: 'owner',
    type: 'editDraft',
    id: 'draft',
    draftVersion: 1,
    at: 2,
  } as const;
  for (const extra of [
    { targets: [] },
    { context: { page: 'other', revision: 'next' } },
  ]) {
    const patch = { summary: review.summary, ...extra };
    const rejected = apply(saved.session, { ...edit, patch });
    assert.ok(!rejected.ok && rejected.code === 'INVALID_INPUT');
    assert.deepEqual(saved.session, before);
  }
  const accepted = apply(saved.session, {
    ...edit,
    patch: { data: 'updated' },
  });
  assert.ok(accepted.ok && accepted.session);
  assert.deepEqual(accepted.session.reviews, [
    { ...before.reviews[0], data: 'updated', draftVersion: 2 },
  ]);
});
