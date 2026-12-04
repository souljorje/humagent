import type { ReviewInput, SavedReview } from '@humagent/contracts/schemas';
import {
  continueChanges,
  isSamePageReply,
  LIMITS,
  OPERATION_EXPIRED,
  ownerContext,
} from '@humagent/shared';

import { ensure } from '#errors';

import { complete, reply, report, respond, withdraw } from './decisions';
import { liveItems, NEW_ITEM } from './items';
import {
  confirmationIntent,
  priorOperation,
  pruneOperations,
  recordOperation,
  replayOperation,
} from './operations';
import { claim, release, take } from './receipts';
import { clean, expire } from './retention';
import { equalJson, orderChanges, readReview } from './reviews';
import { accept, appendSubmission } from './submissions';
import type {
  Artifact,
  ArtifactDetails,
  OperationWrite,
  OutcomeOf,
  Write,
  WriteOf,
  WriteRequest,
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
    mode: 'collect',
    version: 0,
    lastWriteAt: createdAt,
    drafts: [],
    instruction: '',
    instructionVersion: 0,
    submissions: [],
    operations: [],
    attemptGeneration: 0,
    changeOrder: 0,
  };
}

function empty(artifact: Artifact) {
  return (
    !artifact.drafts.length &&
    !artifact.instruction &&
    !artifact.submissions.length &&
    !artifact.attempt &&
    !artifact.operations.length
  );
}

function isIdleExpired(artifact: Artifact, at: number) {
  return at - artifact.lastWriteAt >= IDLE_LIMIT && empty(artifact);
}

function commit(artifact: Artifact, write: Write): Artifact {
  return {
    ...(write.type === 'sweep'
      ? artifact
      : pruneOperations(artifact, write.at)),
    version: artifact.version + 1,
    lastWriteAt:
      write.type === 'sweep'
        ? artifact.lastWriteAt
        : Math.max(artifact.lastWriteAt, write.at),
  };
}

const DRAFT_LIMIT_REACHED = 'Draft limit reached';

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
) {
  const { saved, changeOrder } = prepareReview(artifact, draft, previous);
  const drafts = previous
    ? artifact.drafts.map((item) => (item === previous ? saved : item))
    : [...artifact.drafts, saved];
  return {
    artifact: { ...artifact, drafts, changeOrder },
    saved,
  };
}

function captureReview(artifact: Artifact, input: ReviewInput, at: number) {
  const review = readReview({
    ...input,
    context: { ...input.context, source: artifact.source },
  });
  if (review.relatedTo !== undefined) {
    const original = liveItems(artifact, at).find(
      (entry) => entry.review?.id === review.relatedTo,
    )?.review;
    ensure(
      isSamePageReply(original, review.context.page),
      'Related review must refer to an accepted review on the same page',
    );
  }
  return review;
}

function saveDraft(
  artifact: Artifact,
  write: WriteOf<'saveDraft'>,
): OutcomeOf<'saveDraft'> {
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
  const result = saveReview(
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
  return {
    status: 'accepted',
    artifact: result.artifact,
    reviewId: result.saved.id,
  };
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

function capture({ tool, targets, context, relatedTo }: ReviewInput) {
  return { tool, targets, context: ownerContext(context), relatedTo };
}

function confirm(
  artifact: Artifact,
  write: WriteOf<'confirm'>,
): OutcomeOf<'confirm'> {
  const { operation, mode, review, previous, at } = write;
  ensure(
    mode === artifact.mode,
    'Feedback mode changed. Check the mode and confirm again.',
    'STALE_MODE',
  );
  const draft = previous && draftById(artifact, previous.id);
  const input =
    draft && previous
      ? editReview(draft, review, previous.version)
      : captureReview(artifact, review, at);
  const id = draft?.id ?? operation;
  if (!draft) ensureNewReview(artifact, id);
  if (mode === 'collect') {
    ensure(
      draft || artifact.drafts.length < LIMITS.pending,
      DRAFT_LIMIT_REACHED,
      'LIMIT_REACHED',
    );
    const result = saveReview(artifact, { ...draft, ...input, id }, draft);
    return {
      status: 'accepted',
      mode,
      artifact: recordOperation(result.artifact, {
        kind: 'confirm',
        id: operation,
        at,
        review: { id, version: result.saved.draftVersion },
      }),
      reviewId: id,
      draftVersion: result.saved.draftVersion,
    };
  }
  const { saved, changeOrder } = prepareReview(
    artifact,
    { ...draft, ...input, id },
    draft,
  );
  const next = appendSubmission(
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
      intent: confirmationIntent(write),
      page: saved.context.page,
      reviews: [{ ...saved, lifecycle: NEW_ITEM }],
    },
  );
  return {
    status: 'accepted',
    mode,
    artifact: recordOperation(next, {
      kind: 'confirm',
      id: operation,
      at,
      review: { id, version: saved.draftVersion },
    }),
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

function writeOperation(
  artifact: Artifact,
  write: OperationWrite,
): OutcomeOf<OperationWrite['type']> {
  const prior = priorOperation(artifact, write);
  if (prior === OPERATION_EXPIRED) return { artifact, status: prior };
  if (prior) return replayOperation(artifact, prior, write);
  const { operation: id, at } = write;
  switch (write.type) {
    case 'confirm':
      return confirm(artifact, write);
    case 'send':
      return {
        status: 'accepted',
        artifact: recordOperation(accept(artifact, write), {
          kind: 'send',
          id,
          at,
          submission: id,
        }),
        submission: id,
      } satisfies OutcomeOf<'send'>;
    case 'reply': {
      const { item, block } = write;
      return {
        status: 'accepted',
        artifact: recordOperation(reply(artifact, write), {
          kind: 'reply',
          id,
          at,
          item,
          block,
        }),
        item,
        block,
      } satisfies OutcomeOf<'reply'>;
    }
  }
}

function updated(artifact: Artifact) {
  return { status: 'updated', artifact } as const;
}

function decide(artifact: Artifact, write: Write): OutcomeOf<Write['type']> {
  switch (write.type) {
    case 'rebind':
      return updated({
        ...artifact,
        source: write.source,
        title: write.title,
        sessionKey: write.sessionKey,
      });
    case 'send':
    case 'confirm':
    case 'reply':
      return writeOperation(artifact, write);
    case 'claim':
      return updated(claim(artifact, write.attempt));
    case 'take': {
      const next = take(artifact, write.receipt, write.resume);
      return next.receipt
        ? {
            status: 'delivery',
            artifact: next.artifact,
            delivery: deliveryView(next.artifact, next.receipt, next.attempt),
          }
        : { status: 'waiting', artifact: next.artifact };
    }
    case 'complete':
      return updated(complete(artifact, write));
    case 'report':
      return updated(report(artifact, write));
    case 'respond':
      return updated(respond(artifact, write));
    case 'withdraw':
      return updated(withdraw(artifact, write));
    case 'sweep': {
      const next = pruneOperations(expire(artifact, write.at), write.at);
      return !write.protected && isIdleExpired(next, write.at)
        ? { status: 'removed' }
        : updated(next);
    }
    case 'release':
      return updated(release(artifact, write));
    case 'clean':
      return {
        status: 'cleaned',
        ...clean(artifact, !!write.completedOnly),
      } satisfies OutcomeOf<'clean'>;
    case 'saveDraft':
      return saveDraft(artifact, write);
    case 'setMode':
      return updated(
        write.mode === artifact.mode
          ? artifact
          : { ...artifact, mode: write.mode },
      );
    case 'removeDraft': {
      const draft = draftById(artifact, write.id);
      return updated({
        ...artifact,
        drafts: artifact.drafts.filter((review) => review !== draft),
      });
    }
    case 'setInstruction': {
      const instruction = text(
        write.instruction,
        'Instruction',
        LIMITS.instruction,
        true,
      );
      return updated({
        ...artifact,
        instruction,
        instructionVersion: artifact.instructionVersion + 1,
      });
    }
  }
}

export function apply<const W extends WriteRequest>(
  artifact: Artifact,
  request: W,
  at: number,
): OutcomeOf<W['type']>;
export function apply(
  artifact: Artifact,
  request: WriteRequest,
  at: number,
): OutcomeOf<Write['type']> {
  ensure(Number.isSafeInteger(at), 'Invalid write time');
  const write = { ...request, at };
  const result = decide(artifact, write);
  return result.status !== 'removed' && result.artifact !== artifact
    ? { ...result, artifact: commit(result.artifact, write) }
    : result;
}
