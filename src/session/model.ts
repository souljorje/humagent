import { LIMITS } from '@/shared/limits';
import { isMarkerPosition } from '@/shared/marker';
import {
  markMissingTargets,
  orderChanges,
  pendingReviews,
  readJson,
  readReview,
  readReviewEdit,
} from './reviews';
import type {
  Feedback,
  Result,
  ReviewInput,
  Role,
  SavedReview,
  Session,
  SessionDetails,
  Write,
} from './types';
import { ensure, Failure, text } from './validate';
import { deliveryView } from './views';

type Commit = Partial<Session>;
type Operation<T extends Write['type']> = Extract<Write, { type: T }>;
type DraftInput = ReviewInput &
  Pick<SavedReview, 'id' | 'key' | 'marker' | 'local'>;

const permissions: Record<Write['type'], Role | 'both'> = {
  saveDraft: 'owner',
  editDraft: 'owner',
  removeDraft: 'owner',
  setInstruction: 'owner',
  send: 'owner',
  take: 'agent',
  complete: 'agent',
  end: 'both',
  clean: 'agent',
};

export const IDLE_LIMIT = 3 * 24 * 60 * 60 * 1000;

export function createSession(details: SessionDetails): Session {
  return {
    ...details,
    ended: false,
    version: 0,
    lastWriteAt: details.createdAt,
    reviews: [],
    instruction: '',
    feedback: [],
    completedReceipts: [],
    supersededReceipts: [],
    changeOrder: 0,
  };
}

export function expireIdle(session: Session, at: number): Session | null {
  return at - session.lastWriteAt >= IDLE_LIMIT &&
    !session.reviews.length &&
    !session.instruction.trim() &&
    !session.feedback.length
    ? null
    : session;
}

function commit(session: Session, at: number, changes: Commit): Session {
  return {
    ...session,
    ...changes,
    version: session.version + 1,
    lastWriteAt: Math.max(session.lastWriteAt, at),
  };
}

function draftById(session: Session, id: string) {
  const review = pendingReviews(session).find((draft) => draft.id === id);
  ensure(review, 'Draft not found', 'NOT_FOUND');
  return review;
}

function saveReview(
  session: Session,
  at: number,
  draft: DraftInput,
  previous?: SavedReview,
): Result {
  const { changes, changeOrder } = orderChanges(
    draft.changes,
    previous?.changes ?? [],
    session.changeOrder,
  );
  const saved: SavedReview = {
    ...draft,
    changes,
    draftVersion: (previous?.draftVersion ?? 0) + 1,
  };
  const reviews = previous
    ? session.reviews.map((item) => (item === previous ? saved : item))
    : [...session.reviews, saved];
  return {
    ok: true,
    session: commit(session, at, { reviews, changeOrder }),
    reviewId: saved.id,
  };
}

function saveDraft(session: Session, write: Operation<'saveDraft'>): Result {
  const review = readReview(write.review);
  const { key, marker, local } = readJson({
    ...(write.key === undefined ? {} : { key: write.key }),
    ...(write.marker === undefined ? {} : { marker: write.marker }),
    ...(write.local === undefined ? {} : { local: write.local }),
  });
  const drafts = pendingReviews(session);
  const previous =
    key === undefined
      ? undefined
      : drafts.find((draft) => draft.tool === review.tool && draft.key === key);
  if (key !== undefined) text(key, 'Review key', LIMITS.key);
  if (marker !== undefined)
    ensure(review.targets.length && isMarkerPosition(marker), 'Invalid marker');
  if (!previous) {
    text(write.id, 'Review ID', LIMITS.key);
    ensure(
      !session.reviews.some(({ id }) => id === write.id),
      'Review ID already exists',
    );
    ensure(
      drafts.length < LIMITS.pending,
      'Draft limit reached',
      'SESSION_FULL',
    );
  }
  return saveReview(
    session,
    write.at,
    {
      ...review,
      id: previous?.id ?? write.id,
      ...(key === undefined ? {} : { key }),
      ...(marker === undefined ? {} : { marker: { x: marker.x, y: marker.y } }),
      ...(local === undefined ? {} : { local }),
    },
    previous,
  );
}

function editDraft(session: Session, write: Operation<'editDraft'>): Result {
  const previous = draftById(session, write.id);
  ensure(
    previous.draftVersion === write.draftVersion,
    'Draft changed while it was open',
    'STALE_DRAFT',
  );
  const {
    id,
    key,
    marker,
    local,
    draftVersion: _,
    changes,
    ...recorded
  } = previous;
  const review = readReviewEdit(
    {
      ...recorded,
      changes: changes.map(({ order: _order, ...change }) => change),
    },
    write.patch,
  );
  return saveReview(
    session,
    write.at,
    {
      ...review,
      id,
      ...(key === undefined ? {} : { key }),
      ...(marker !== undefined && review.targets.length ? { marker } : {}),
      ...(local === undefined ? {} : { local }),
    },
    previous,
  );
}

function send(session: Session, write: Operation<'send'>): Session {
  ensure(
    Array.isArray(write.checked),
    'Selection must be an array',
    'INVALID_SELECTION',
  );
  const checked = new Set(write.checked);
  const selected = pendingReviews(session).filter(({ id }) => checked.has(id));
  ensure(
    selected.length === checked.size && checked.size === write.checked.length,
    'Each selected ID must name a different draft',
    'INVALID_SELECTION',
  );
  const instruction = session.instruction.trim()
    ? session.instruction
    : undefined;
  ensure(
    selected.length || instruction,
    'Select a draft or add an instruction',
    'EMPTY_SEND',
  );
  ensure(
    session.feedback.length < LIMITS.feedback,
    'Feedback limit reached',
    'SESSION_FULL',
  );
  text(write.id, 'Feedback ID', LIMITS.key);
  text(write.revision, 'Revision', LIMITS.key);
  ensure(
    !session.feedback.some(({ id }) => id === write.id),
    'Feedback ID already exists',
  );
  const feedback: Feedback = {
    id: write.id,
    revision: write.revision,
    reviewIds: selected.map(({ id }) => id),
    deliveries: 0,
    ...(instruction === undefined ? {} : { instruction }),
  };
  return commit(session, write.at, {
    reviews: session.reviews.map((review) =>
      checked.has(review.id)
        ? markMissingTargets(review, write.revision, write.resolution)
        : review,
    ),
    instruction: '',
    feedback: [...session.feedback, feedback],
  });
}

function take(session: Session, write: Operation<'take'>): Result {
  if (!session.feedback.length) return { ok: true, session };
  text(write.receipt, 'Receipt ID', LIMITS.key);
  ensure(
    session.receipt?.id !== write.receipt &&
      !session.completedReceipts.includes(write.receipt) &&
      !session.supersededReceipts.includes(write.receipt),
    'Receipt ID already exists',
  );
  const count = LIMITS.feedbackPerReceipt;
  const feedbackIds = session.feedback.slice(0, count).map(({ id }) => id);
  const next = commit(session, write.at, {
    receipt: { id: write.receipt, feedbackIds },
    supersededReceipts: session.receipt
      ? [...session.supersededReceipts, session.receipt.id]
      : session.supersededReceipts,
    feedback: session.feedback.map((item, index) =>
      index < count ? { ...item, deliveries: item.deliveries + 1 } : item,
    ),
  });
  return { ok: true, session: next, delivery: deliveryView(next)! };
}

function complete(
  session: Session,
  write: Operation<'complete'>,
): Session | null {
  if (session.completedReceipts.includes(write.receipt)) return session;
  const receipt = session.receipt;
  ensure(
    receipt && receipt.id === write.receipt,
    'Receipt is unknown or superseded',
    'STALE_RECEIPT',
  );
  const feedbackIds = new Set(receipt.feedbackIds);
  const feedback = session.feedback.filter(({ id }) => !feedbackIds.has(id));
  if (session.ended && !feedback.length) return null;
  const reviewIds = new Set(
    session.feedback
      .filter(({ id }) => feedbackIds.has(id))
      .flatMap((item) => item.reviewIds),
  );
  const { receipt: _, ...cleared } = session;
  return commit(cleared, write.at, {
    reviews: session.reviews.filter(({ id }) => !reviewIds.has(id)),
    feedback,
    completedReceipts: [...session.completedReceipts, receipt.id],
  });
}

function end(session: Session, write: Operation<'end'>): Session | null {
  const drafts = new Set(pendingReviews(session));
  const count = drafts.size;
  ensure(
    !count || write.discard === true,
    `Confirm discard of ${count} drafts`,
    'DISCARD_REQUIRED',
  );
  if (!session.feedback.length) return null;
  return commit(session, write.at, {
    ended: true,
    reviews: session.reviews.filter((review) => !drafts.has(review)),
    instruction: '',
  });
}

/** Apply one write. A null session means the caller must delete the stored record. */
export function apply(session: Session, write: Write): Result {
  try {
    const role = permissions[write.type];
    ensure(
      (write.role === 'owner' || write.role === 'agent') &&
        (role === 'both' || role === write.role),
      'This role cannot apply the write',
      'FORBIDDEN',
    );
    ensure(Number.isSafeInteger(write.at), 'Invalid write time');
    if (write.type === 'clean')
      return { ok: true, session: session.ended ? null : session };
    if (write.type === 'end') return { ok: true, session: end(session, write) };
    if (write.type === 'complete')
      return { ok: true, session: complete(session, write) };
    ensure(
      !session.ended || (write.type === 'take' && session.feedback.length),
      'Session has ended',
      'ENDED',
    );
    switch (write.type) {
      case 'saveDraft':
        return saveDraft(session, write);
      case 'editDraft':
        return editDraft(session, write);
      case 'removeDraft': {
        const draft = draftById(session, write.id);
        const reviews = session.reviews.filter((review) => review !== draft);
        return { ok: true, session: commit(session, write.at, { reviews }) };
      }
      case 'setInstruction': {
        const instruction = text(
          write.instruction,
          'Instruction',
          LIMITS.instruction,
          true,
        );
        return {
          ok: true,
          session: commit(session, write.at, { instruction }),
        };
      }
      case 'send':
        return { ok: true, session: send(session, write) };
      case 'take':
        return take(session, write);
    }
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
}
