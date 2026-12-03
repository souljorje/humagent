import { LIMITS } from '@humagent/contracts/values';
import type { ReviewData, SavedReview } from '@humagent/contracts/values';

import { orderChanges, readJson, readReview, readReviewEdit } from './reviews';
import {
  accept,
  claim,
  clean,
  complete,
  release,
  report,
  take,
} from './submissions';
import type {
  Artifact,
  ArtifactDetails,
  Result,
  Write,
  WriteOf,
} from './types';
import { ensure, Failure, text } from './validate';
import { deliveryView } from './views';

type DraftInput = ReviewData &
  Pick<SavedReview, 'id' | 'key' | 'marker' | 'local'>;

const IDLE_LIMIT = 3 * 24 * 60 * 60 * 1000;

export function createArtifact({
  id,
  title,
  source,
  sessionKey,
  createdAt,
}: ArtifactDetails): Artifact {
  return {
    id,
    title,
    source,
    sessionKey,
    createdAt,
    ended: false,
    version: 0,
    lastWriteAt: createdAt,
    drafts: [],
    instruction: '',
    instructionVersion: 0,
    submissions: [],
    retiredAttempts: [],
    changeOrder: 0,
  };
}

function empty(artifact: Artifact) {
  return (
    !artifact.drafts.length &&
    !artifact.instruction &&
    !artifact.submissions.length &&
    !artifact.attempt
  );
}

export function isIdleExpired(artifact: Artifact, at: number) {
  return at - artifact.lastWriteAt >= IDLE_LIMIT && empty(artifact);
}

function commit(artifact: Artifact, at: number): Artifact {
  return {
    ...artifact,
    version: artifact.version + 1,
    lastWriteAt: Math.max(artifact.lastWriteAt, at),
  };
}

function draftById(artifact: Artifact, id: string) {
  const review = artifact.drafts.find((draft) => draft.id === id);
  ensure(review, 'Draft not found', 'DRAFT_NOT_FOUND');
  return review;
}

function saveReview(
  artifact: Artifact,
  draft: DraftInput,
  previous?: SavedReview,
): Result {
  const { changes, changeOrder } = orderChanges(
    draft.changes,
    previous?.changes ?? [],
    artifact.changeOrder,
  );
  const saved: SavedReview = {
    ...draft,
    changes,
    draftVersion: (previous?.draftVersion ?? 0) + 1,
  };
  const drafts = previous
    ? artifact.drafts.map((item) => (item === previous ? saved : item))
    : [...artifact.drafts, saved];
  return {
    ok: true,
    artifact: { ...artifact, drafts, changeOrder },
    reviewId: saved.id,
  };
}

function saveDraft(artifact: Artifact, write: WriteOf<'saveDraft'>): Result {
  const review = readReview({
    ...write.review,
    context: { ...write.review.context, source: artifact.source },
  });
  if (review.relatedTo) {
    const original = artifact.submissions
      .flatMap(({ reviews }) => reviews)
      .find(({ id }) => id === review.relatedTo);
    ensure(
      original?.outcome?.state === 'needs-input' &&
        original.context.page === review.context.page,
      'Related review must answer Needs input on the same page',
    );
  }
  const { key, marker, local } = readJson({
    ...(write.key === undefined ? {} : { key: write.key }),
    ...(write.marker === undefined ? {} : { marker: write.marker }),
    ...(write.local === undefined ? {} : { local: write.local }),
  });
  const drafts = artifact.drafts;
  const previous =
    key === undefined
      ? undefined
      : drafts.find(
          (draft) =>
            draft.tool === review.tool &&
            draft.key === key &&
            draft.context.source?.value === artifact.source.value &&
            draft.context.source?.kind === artifact.source.kind,
        );
  if (key !== undefined) text(key, 'Review key', LIMITS.key);
  if (marker !== undefined)
    ensure(review.targets.length, 'A marker requires a target');
  if (!previous) {
    text(write.id, 'Review ID', LIMITS.key);
    ensure(
      !artifact.drafts.some(({ id }) => id === write.id),
      'Review ID already exists',
    );
    ensure(
      drafts.length < LIMITS.pending,
      'Draft limit reached',
      'SESSION_FULL',
    );
  }
  return saveReview(
    artifact,
    {
      ...review,
      id: previous?.id ?? write.id,
      ...(key === undefined ? {} : { key }),
      ...(marker === undefined ? {} : { marker }),
      ...(local === undefined ? {} : { local }),
    },
    previous,
  );
}

function editDraft(artifact: Artifact, write: WriteOf<'editDraft'>): Result {
  const previous = draftById(artifact, write.id);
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
    artifact,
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

function end(artifact: Artifact, discard: boolean | undefined): Artifact {
  return {
    ...artifact,
    ended: true,
    ...(discard
      ? {
          drafts: [],
          instruction: '',
          instructionVersion: artifact.instructionVersion + 1,
        }
      : {}),
  };
}

function decide(artifact: Artifact, write: Write): Result {
  switch (write.type) {
    case 'open':
      return { ok: true, artifact: { ...artifact, ended: false } };
    case 'rebind':
      return {
        ok: true,
        artifact: {
          ...artifact,
          source: write.source,
          title: write.title,
          sessionKey: write.sessionKey,
        },
      };
    case 'send':
      return {
        ok: true,
        artifact: accept(artifact, write),
        submission: write.operation,
      };
    case 'claim':
      return { ok: true, artifact: claim(artifact, write.attempt) };
    case 'take': {
      const next = take(artifact, write.receipt, write.resume);
      return {
        ok: true,
        artifact: next.artifact,
        delivery: next.receipt && deliveryView(next.artifact, next.receipt),
      };
    }
    case 'complete':
      return { ok: true, artifact: complete(artifact, write) };
    case 'report':
      return { ok: true, artifact: report(artifact, write) };
    case 'release':
      return { ok: true, artifact: release(artifact, write) };
    case 'end':
      return { ok: true, artifact: end(artifact, write.discard) };
    case 'clean': {
      const next = clean(artifact, !!write.completedOnly);
      return {
        ok: true,
        artifact:
          !write.completedOnly && !write.waiting && next.ended && empty(next)
            ? null
            : next,
      };
    }
  }
  ensure(!artifact.ended, 'Artifact has ended', 'ENDED');
  switch (write.type) {
    case 'saveDraft':
      return saveDraft(artifact, write);
    case 'editDraft':
      return editDraft(artifact, write);
    case 'removeDraft': {
      const draft = draftById(artifact, write.id);
      return {
        ok: true,
        artifact: {
          ...artifact,
          drafts: artifact.drafts.filter((review) => review !== draft),
        },
      };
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
        artifact: {
          ...artifact,
          instruction,
          instructionVersion: artifact.instructionVersion + 1,
        },
      };
    }
  }
}

export function apply(artifact: Artifact, write: Write): Result {
  try {
    ensure(Number.isSafeInteger(write.at), 'Invalid write time');
    const result = decide(artifact, write);
    if (result.ok && result.artifact && result.artifact !== artifact)
      return { ...result, artifact: commit(result.artifact, write.at) };
    return result;
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
}
