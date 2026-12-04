import type { ReviewInput, SavedReview } from '@humagent/contracts/schemas';
import {
  changeInput,
  continueChanges,
  isSamePageReply,
  LIMITS,
  ownerContext,
} from '@humagent/shared';

import { ARTIFACT_ENDED, ensure } from '#errors';

import { complete, report, respond, withdraw } from './decisions';
import { expired, NEW_ITEM } from './items';
import { claim, release, take } from './receipts';
import { clean, ensureUnusedReplyId, expire, reply } from './retention';
import { equalJson, orderChanges, readReview } from './reviews';
import { accept, appendSubmission } from './submissions';
import type {
  Artifact,
  ArtifactDetails,
  Result,
  Write,
  WriteOf,
} from './types';
import { text } from './validate';
import { deliveryView } from './views';

type DraftInput = Omit<SavedReview, 'changes' | 'draftVersion'> &
  Pick<ReviewInput, 'changes'>;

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
    mode: 'collect',
    version: 0,
    lastWriteAt: createdAt,
    drafts: [],
    instruction: '',
    instructionVersion: 0,
    submissions: [],
    removedOperations: [],
    attemptGeneration: 0,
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

const DRAFT_LIMIT_REACHED = 'Draft limit reached';
const CONFIRMATION_CONFLICT = 'Confirmation ID already names different content';

function draftById(artifact: Artifact, id: string) {
  const review = artifact.drafts.find((draft) => draft.id === id);
  ensure(review, 'Draft not found', 'DRAFT_NOT_FOUND');
  return review;
}

function prepareReview(
  artifact: Artifact,
  draft: DraftInput,
  previous?: SavedReview,
) {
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
  return { saved, changeOrder };
}

function saveReview(
  artifact: Artifact,
  draft: DraftInput,
  previous?: SavedReview,
): Result {
  const { saved, changeOrder } = prepareReview(artifact, draft, previous);
  const drafts = previous
    ? artifact.drafts.map((item) => (item === previous ? saved : item))
    : [...artifact.drafts, saved];
  return {
    artifact: { ...artifact, drafts, changeOrder },
    reviewId: saved.id,
  };
}

function captureReview(artifact: Artifact, input: ReviewInput, at: number) {
  const review = readReview({
    ...input,
    context: { ...input.context, source: artifact.source },
  });
  if (review.relatedTo !== undefined) {
    const original = artifact.submissions
      .flatMap(({ reviews }) => reviews)
      .find(
        ({ id, lifecycle }) =>
          id === review.relatedTo && !expired(lifecycle, at),
      );
    ensure(
      isSamePageReply(original, review.context.page),
      'Related review must refer to an accepted review on the same page',
    );
  }
  return review;
}

function saveDraft(artifact: Artifact, write: WriteOf<'saveDraft'>): Result {
  const review = captureReview(artifact, write.review, write.at);
  const { key, marker, local } = write;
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
    ensureNewReview(artifact, write.id);
    ensure(
      drafts.length < LIMITS.pending,
      DRAFT_LIMIT_REACHED,
      'LIMIT_REACHED',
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

function ensureNewReview(artifact: Artifact, id: string) {
  ensure(
    !artifact.drafts.some((draft) => draft.id === id) &&
      !artifact.submissions.some(({ reviews }) =>
        reviews.some((review) => review.id === id),
      ),
    'Review ID already exists',
    'OPERATION_CONFLICT',
  );
}

function reviewInput({
  changes,
  tool,
  targets,
  summary,
  context,
  data,
  relatedTo,
}: SavedReview): ReviewInput {
  return {
    tool,
    targets,
    summary,
    context: ownerContext(context),
    changes: changes.map(changeInput),
    ...(data === undefined ? {} : { data }),
    ...(relatedTo === undefined ? {} : { relatedTo }),
  };
}

function sameConfirmation(
  saved: SavedReview,
  input: ReviewInput,
  editing: boolean,
) {
  return equalJson(reviewInput(saved), {
    ...input,
    changes: editing
      ? continueChanges(input.changes, saved.changes)
      : input.changes,
  });
}

function capture({ tool, targets, context, relatedTo }: ReviewInput) {
  return { tool, targets, context: ownerContext(context), relatedTo };
}

function confirm(artifact: Artifact, write: WriteOf<'confirm'>): Result {
  const { operation, mode, review, previous } = write;
  ensureUnusedReplyId(artifact, operation);
  const intent = { kind: 'live' as const, ...(previous ? { previous } : {}) };
  const submitted = artifact.submissions.find(({ id }) => id === operation);
  if (submitted) {
    const [saved] = submitted.reviews;
    ensure(
      mode === 'live' &&
        equalJson(submitted.intent, intent) &&
        saved &&
        sameConfirmation(saved, review, !!previous),
      CONFIRMATION_CONFLICT,
      'OPERATION_CONFLICT',
    );
    return { artifact, reviewId: saved.id, submission: operation };
  }
  const repeatedDraft =
    mode === 'collect' &&
    (artifact.drafts.find(
      ({ confirmationId }) => confirmationId === operation,
    ) ??
      artifact.submissions
        .values()
        .flatMap(({ reviews }) => reviews)
        .find(({ confirmationId }) => confirmationId === operation));
  if (repeatedDraft) {
    ensure(
      repeatedDraft.id === (previous?.id ?? operation) &&
        repeatedDraft.draftVersion === (previous?.version ?? 0) + 1 &&
        sameConfirmation(repeatedDraft, review, !!previous),
      CONFIRMATION_CONFLICT,
      'OPERATION_CONFLICT',
    );
    return { artifact, reviewId: repeatedDraft.id };
  }
  ensure(!artifact.ended, ARTIFACT_ENDED, 'ENDED');
  ensure(
    mode === artifact.mode,
    'Feedback mode changed. Check the mode and confirm again.',
    'STALE_MODE',
  );
  text(operation, 'Confirmation ID', LIMITS.key);
  const draft = previous && draftById(artifact, previous.id);
  const input = draft
    ? editReview(draft, review, previous!.version)
    : captureReview(artifact, review, write.at);
  const id = draft?.id ?? operation;
  if (!draft) ensureNewReview(artifact, id);
  if (mode === 'collect') {
    ensure(
      draft || artifact.drafts.length < LIMITS.pending,
      DRAFT_LIMIT_REACHED,
      'LIMIT_REACHED',
    );
    return saveReview(
      artifact,
      { ...draft, ...input, id, confirmationId: operation },
      draft,
    );
  }
  const { saved, changeOrder } = prepareReview(
    artifact,
    { ...draft, ...input, id },
    draft,
  );
  return {
    artifact: appendSubmission(
      {
        ...artifact,
        changeOrder,
        drafts: draft
          ? artifact.drafts.filter((item) => item !== draft)
          : artifact.drafts,
      },
      {
        id: operation,
        revision: saved.context.revision,
        source: artifact.source,
        intent,
        page: saved.context.page,
        reviews: [{ ...saved, lifecycle: NEW_ITEM }],
      },
    ),
    reviewId: id,
    submission: operation,
  };
}

function editReview(draft: SavedReview, input: ReviewInput, version: number) {
  ensure(
    draft.draftVersion === version,
    'Draft changed while it was open',
    'STALE_DRAFT',
  );
  ensure(
    equalJson(capture(draft), capture(input)),
    'Confirmation changed the captured targets or context',
    'STALE_DRAFT',
  );
  const { changes, ...review } = input;
  return readReview({
    ...review,
    context: draft.context,
    changes: continueChanges(changes, draft.changes),
  });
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
      return { artifact: { ...artifact, ended: false } };
    case 'rebind':
      return {
        artifact: {
          ...artifact,
          source: write.source,
          title: write.title,
          sessionKey: write.sessionKey,
        },
      };
    case 'send':
      ensureUnusedReplyId(artifact, write.operation);
      return {
        artifact: accept(artifact, write),
        submission: write.operation,
      };
    case 'confirm':
      return confirm(artifact, write);
    case 'claim':
      return { artifact: claim(artifact, write.attempt) };
    case 'take': {
      const next = take(artifact, write.receipt, write.resume);
      return {
        artifact: next.artifact,
        delivery: next.receipt && deliveryView(next.artifact, next.receipt),
      };
    }
    case 'complete':
      return { artifact: complete(artifact, write) };
    case 'report':
      return { artifact: report(artifact, write) };
    case 'respond':
      return { artifact: respond(artifact, write) };
    case 'withdraw':
      return { artifact: withdraw(artifact, write) };
    case 'reply':
      return { artifact: reply(artifact, write) };
    case 'expire':
      return { artifact: expire(artifact, write.at) };
    case 'release':
      return { artifact: release(artifact, write) };
    case 'end':
      return { artifact: end(artifact, write.discard) };
    case 'clean': {
      const next = clean(artifact, !!write.completedOnly);
      return {
        artifact:
          !write.completedOnly && !write.waiting && next.ended && empty(next)
            ? null
            : next,
      };
    }
  }
  ensure(!artifact.ended, ARTIFACT_ENDED, 'ENDED');
  switch (write.type) {
    case 'saveDraft':
      return saveDraft(artifact, write);
    case 'setMode':
      return {
        artifact:
          write.mode === artifact.mode
            ? artifact
            : { ...artifact, mode: write.mode },
      };
    case 'removeDraft': {
      const draft = draftById(artifact, write.id);
      return {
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
  ensure(Number.isSafeInteger(write.at), 'Invalid write time');
  if (
    'operation' in write &&
    artifact.removedOperations.includes(write.operation)
  )
    return { artifact, alreadyProcessed: true };
  const result = decide(artifact, write);
  if (result.artifact && result.artifact !== artifact)
    return { ...result, artifact: commit(result.artifact, write.at) };
  return result;
}
