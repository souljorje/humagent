import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { ReviewContent, ReviewInput } from '@humagent/contracts/review';
import type { DraftReview } from '@humagent/contracts/stored';
import {
  continueChanges,
  instructionTool,
  isSamePageReply,
  LIMITS,
  ownerContext,
} from '@humagent/shared';
import {
  ALREADY_PROCESSED,
  OPERATION_EXPIRED,
} from '@humagent/shared/operation-id';

import { ensure } from '#errors';

import { reply } from './clarification';
import {
  ensureOperationTime,
  ensureReplayIntent,
  findReplayDetail,
  priorOperation,
  type RecordFor,
  recordOperation,
  removeExpiredOperationRecords,
} from './operation-records';
import { deliveryView } from './projections';
import { acquire, claim, release } from './receipts';
import { complete, report, respond } from './reporting';
import { clean, expire } from './retention';
import { retainedReviews } from './review-lifecycle';
import { isEqualJson, orderChanges, readReview } from './reviews';
import {
  accept,
  acceptedReview,
  appendSubmission,
  ensureUnusedReviewId,
} from './submissions';
import type {
  Artifact,
  ArtifactDetails,
  OperationWrite,
  OutcomeOf,
  Write,
  WriteOf,
  WriteRequest,
} from './types';
import { requireBoundedText } from './validate';
import { withdraw } from './withdrawal';

type DraftInput = Omit<DraftReview, 'content' | 'draftVersion'> & {
  readonly content: Omit<ReviewContent, 'changes'> &
    Pick<ReviewInput, 'changes'>;
};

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
    version: 0,
    drafts: [],
    instruction: '',
    instructionVersion: 0,
    reviews: [],
    submissions: [],
    operations: [],
    claimGeneration: 0,
    changeOrder: 0,
  };
}

const DRAFT_LIMIT_REACHED = 'Draft limit reached';

function ensureCurrentDraft(
  draft: DraftReview | undefined,
  expected: OwnerInput<'removeDraft'> | undefined,
) {
  ensure(
    draft?.id === expected?.id && draft?.draftVersion === expected?.version,
    'Draft changed while it was open',
    'STALE_DRAFT',
  );
}

function prepareReview(
  artifact: Artifact,
  draft: DraftInput,
  previous?: DraftReview,
) {
  const { changes, changeOrder } = orderChanges(
    draft.content.changes,
    previous?.content.changes ?? [],
    artifact.changeOrder,
  );
  const saved: DraftReview = {
    ...draft,
    content: { ...draft.content, changes },
    draftVersion: (previous?.draftVersion ?? 0) + 1,
  };
  return { saved, changeOrder };
}

function saveReview(
  artifact: Artifact,
  saved: DraftReview,
  previous?: DraftReview,
) {
  const drafts = previous
    ? artifact.drafts.map((review) => (review === previous ? saved : review))
    : [...artifact.drafts, saved];
  return { ...artifact, drafts };
}

function captureReview(artifact: Artifact, input: ReviewInput, at: number) {
  const review = readReview({
    ...input,
    context: { ...input.context, source: artifact.source },
  });
  if (review.relatedTo !== undefined) {
    const original = retainedReviews(artifact, at).find(
      ({ id, content }) =>
        id === review.relatedTo && content.tool !== instructionTool.id,
    );
    ensure(
      isSamePageReply(original?.content, review.context.page),
      'Related review must refer to an accepted review on the same page',
    );
  }
  return review;
}

function saveDraft(
  artifact: Artifact,
  write: WriteOf<'saveDraft'>,
): OutcomeOf<'saveDraft'> {
  const { key, marker, local } = write;
  const drafts = artifact.drafts;
  const previous =
    key === undefined
      ? undefined
      : drafts.find(
          (draft) =>
            draft.content.tool === write.review.tool &&
            draft.key === key &&
            draft.content.context.source.value === artifact.source.value &&
            draft.content.context.source.kind === artifact.source.kind,
        );
  ensureCurrentDraft(previous, write.previous);
  if (key !== undefined) requireBoundedText(key, 'Review key', LIMITS.key);
  const review = captureReview(artifact, write.review, write.at);
  if (marker !== undefined)
    ensure(review.targets.length, 'A marker requires a target');
  if (!previous) {
    requireBoundedText(write.id, 'Review ID', LIMITS.key);
    ensureUnusedReviewId(artifact, write.id);
    ensure(
      drafts.length < LIMITS.pending,
      DRAFT_LIMIT_REACHED,
      'LIMIT_REACHED',
    );
  }
  const { saved, changeOrder } = prepareReview(
    artifact,
    {
      content: review,
      id: previous?.id ?? write.id,
      ...(key === undefined ? {} : { key }),
      ...(marker === undefined ? {} : { marker }),
      ...(local === undefined ? {} : { local }),
    },
    previous,
  );
  return {
    status: 'accepted',
    artifact: saveReview({ ...artifact, changeOrder }, saved, previous),
    reviewId: saved.id,
  };
}

function reviewCapture({ tool, targets, context, relatedTo }: ReviewInput) {
  return { tool, targets, context: ownerContext(context), relatedTo };
}

function confirm(
  artifact: Artifact,
  write: WriteOf<'confirm'>,
): OutcomeOf<'confirm'> {
  const { operation, intent, review, previous, at } = write;
  const draft =
    previous && artifact.drafts.find(({ id }) => id === previous.id);
  if (previous) ensure(draft, 'Draft not found', 'DRAFT_NOT_FOUND');
  const input =
    draft && previous
      ? editReview(draft, review, previous.version)
      : captureReview(artifact, review, at);
  const id = draft?.id ?? operation;
  if (!draft) ensureUnusedReviewId(artifact, id);
  if (intent === 'save-draft')
    ensure(
      draft || artifact.drafts.length < LIMITS.pending,
      DRAFT_LIMIT_REACHED,
      'LIMIT_REACHED',
    );
  const { saved, changeOrder } = prepareReview(
    artifact,
    { ...draft, content: input, id },
    draft,
  );
  const next = recordOperation(
    { ...artifact, changeOrder },
    {
      kind: 'confirm',
      intent,
      id: operation,
      at,
      review: { id, version: saved.draftVersion },
    },
  );
  if (intent === 'save-draft')
    return {
      status: 'accepted',
      intent,
      artifact: saveReview(next, saved, draft),
      reviewId: id,
      draftVersion: saved.draftVersion,
    };
  const published = appendSubmission(
    {
      ...next,
      drafts: draft
        ? artifact.drafts.filter((review) => review !== draft)
        : artifact.drafts,
    },
    {
      id: operation,
      revision: saved.content.context.revision,
      source: artifact.source,
      intent: {
        kind: 'confirm',
        ...(previous === undefined ? {} : { previous }),
      },
      page: saved.content.context.page,
    },
    [acceptedReview(operation, saved)],
  );
  return {
    status: 'accepted',
    intent,
    artifact: published,
    reviewId: id,
    submission: operation,
  };
}

function editReview(draft: DraftReview, input: ReviewInput, version: number) {
  ensure(
    draft.draftVersion === version,
    'Draft changed while it was open',
    'STALE_DRAFT',
  );
  ensure(
    isEqualJson(reviewCapture(draft.content), reviewCapture(input)),
    'Confirmation changed the captured targets or context',
    'STALE_DRAFT',
  );
  const { changes, ...review } = input;
  return readReview({
    ...review,
    context: draft.content.context,
    changes: continueChanges(changes, draft.content.changes),
  });
}

type Transition<W, O> = (artifact: Artifact, write: W) => O;

type ProcessedOperation = {
  readonly artifact: Artifact;
  readonly status: typeof ALREADY_PROCESSED | typeof OPERATION_EXPIRED;
};

function repeatSafe<W extends OperationWrite, O>(
  run: Transition<W, O>,
  acknowledge: (artifact: Artifact, record: RecordFor<W>) => O,
): Transition<W, O | ProcessedOperation> {
  return (artifact, write) => {
    ensureOperationTime(write.operation, write.at);
    const prior = priorOperation(artifact, write.operation, write.at);
    if (prior === OPERATION_EXPIRED) return { artifact, status: prior };
    if (!prior) return run(artifact, write);
    const replay = findReplayDetail(artifact, prior, write.at);
    if (!replay) return { artifact, status: ALREADY_PROCESSED };
    ensureReplayIntent(replay, write);
    return acknowledge(artifact, replay.record);
  };
}

function send(artifact: Artifact, write: WriteOf<'send'>): OutcomeOf<'send'> {
  const { operation: id, at } = write;
  return {
    status: 'accepted',
    artifact: recordOperation(accept(artifact, write), {
      kind: 'send',
      id,
      at,
      submission: id,
    }),
    submission: id,
  };
}

function confirmReplay(
  artifact: Artifact,
  { intent, id, review }: RecordFor<WriteOf<'confirm'>>,
): OutcomeOf<'confirm'> {
  return intent === 'publish'
    ? {
        artifact,
        status: 'replayed',
        intent,
        reviewId: review.id,
        submission: id,
      }
    : {
        artifact,
        status: 'replayed',
        intent,
        reviewId: review.id,
        draftVersion: review.version,
      };
}

function acceptReply(
  artifact: Artifact,
  write: WriteOf<'reply'>,
): OutcomeOf<'reply'> {
  const { operation: id, at, review, block } = write;
  return {
    status: 'accepted',
    artifact: recordOperation(reply(artifact, write), {
      kind: 'reply',
      id,
      at,
      review,
      block,
    }),
    review,
    block,
  };
}

function updatedArtifact(artifact: Artifact) {
  return { status: 'updated', artifact } as const;
}

type Transitions = {
  [K in Write['type']]: {
    readonly run: Transition<WriteOf<K>, OutcomeOf<K>>;
    readonly removeExpiredWhenUnchanged?: boolean;
  };
};

const transitions: Transitions = {
  rebind: {
    run: (artifact, { source, title, sessionKey }) =>
      updatedArtifact({ ...artifact, source, title, sessionKey }),
  },
  send: {
    run: repeatSafe(send, (artifact, { submission }) => ({
      status: 'replayed',
      artifact,
      submission,
    })),
  },
  confirm: { run: repeatSafe(confirm, confirmReplay) },
  reply: {
    run: repeatSafe(acceptReply, (artifact, { review, block }) => ({
      status: 'replayed',
      artifact,
      review,
      block,
    })),
  },
  claim: {
    run: (artifact, write) => updatedArtifact(claim(artifact, write.claim)),
  },
  acquire: {
    run(artifact, write) {
      const next = acquire(artifact, write.resume);
      return next.receipt
        ? {
            status: 'delivery',
            artifact: next.artifact,
            delivery: deliveryView(next.artifact, next.receipt, next.claim),
          }
        : { status: 'waiting', artifact: next.artifact };
    },
  },
  complete: {
    run: (artifact, write) => updatedArtifact(complete(artifact, write)),
  },
  report: {
    run: (artifact, write) => updatedArtifact(report(artifact, write)),
  },
  respond: {
    run: (artifact, write) => updatedArtifact(respond(artifact, write)),
  },
  withdraw: {
    run: (artifact, write) => updatedArtifact(withdraw(artifact, write)),
  },
  expire: {
    run: (artifact, write) => updatedArtifact(expire(artifact, write.at)),
    removeExpiredWhenUnchanged: true,
  },
  release: {
    run: (artifact, write) => updatedArtifact(release(artifact, write)),
  },
  clean: {
    run: (artifact, write) => ({
      status: 'cleaned',
      ...clean(artifact, !!write.completedOnly),
    }),
  },
  saveDraft: { run: saveDraft },
  removeDraft: {
    run(artifact, write) {
      const draft = artifact.drafts.find(({ id }) => id === write.id);
      ensureCurrentDraft(draft, write);
      return updatedArtifact({
        ...artifact,
        drafts: artifact.drafts.filter((review) => review !== draft),
      });
    },
  },
  setInstruction: {
    run(artifact, write) {
      ensure(
        artifact.instructionVersion === write.instructionVersion,
        'Instruction changed while it was open',
        'STALE_DRAFT',
      );
      const instruction = requireBoundedText(
        write.instruction,
        'Instruction',
        LIMITS.instruction,
        true,
      );
      return updatedArtifact({
        ...artifact,
        instruction,
        instructionVersion: artifact.instructionVersion + 1,
      });
    },
  },
} satisfies Transitions;

function decide<K extends Write['type']>(
  artifact: Artifact,
  write: WriteOf<K> & { readonly type: K },
): OutcomeOf<K> {
  const { run, removeExpiredWhenUnchanged } = transitions[write.type];
  const result = run(artifact, write);
  if (result.artifact === artifact && !removeExpiredWhenUnchanged)
    return result;
  const next = removeExpiredOperationRecords(result.artifact, write.at);
  if (next === artifact) return result;
  return { ...result, artifact: { ...next, version: artifact.version + 1 } };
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
  if (request.type === 'saveDraft' || request.type === 'confirm')
    ensure(
      request.review.tool !== instructionTool.id,
      'Only Send can accept an instruction',
    );
  return decide(artifact, { ...request, at });
}
