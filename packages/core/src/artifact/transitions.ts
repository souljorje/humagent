import type { OwnerInput } from '@humagent/contracts/capabilities';
import type { ReviewContent, ReviewInput } from '@humagent/contracts/review';
import type { DraftReview } from '@humagent/contracts/stored';
import {
  continueChanges,
  isSamePageReply,
  LIMITS,
  ownerContext,
} from '@humagent/shared';
import { OPERATION_EXPIRED } from '@humagent/shared/operation-id';

import { ensure } from '#errors';

import { reply } from './clarification';
import { retainedItems } from './items';
import {
  priorOperation,
  pruneOperations,
  recordOperation,
  replayOperation,
} from './operation-records';
import { deliveryView } from './projections';
import { claim, release, take } from './receipts';
import { complete, report, respond } from './reporting';
import { clean, expire } from './retention';
import { equalJson, orderChanges, readReview } from './reviews';
import { accept, acceptedReview, appendSubmission } from './submissions';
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
    submissions: [],
    operations: [],
    attemptGeneration: 0,
    changeOrder: 0,
  };
}

const DRAFT_LIMIT_REACHED = 'Draft limit reached';

function checkDraft(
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
    ? artifact.drafts.map((item) => (item === previous ? saved : item))
    : [...artifact.drafts, saved];
  return { ...artifact, drafts };
}

function captureReview(artifact: Artifact, input: ReviewInput, at: number) {
  const review = readReview({
    ...input,
    context: { ...input.context, source: artifact.source },
  });
  if (review.relatedTo !== undefined) {
    const original = retainedItems(artifact, at).find(
      (entry) => entry.review?.id === review.relatedTo,
    )?.review;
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
  checkDraft(previous, write.previous);
  if (key !== undefined) text(key, 'Review key', LIMITS.key);
  const review = captureReview(artifact, write.review, write.at);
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
  const { operation, intent, review, previous, at } = write;
  const draft =
    previous && artifact.drafts.find(({ id }) => id === previous.id);
  if (previous) ensure(draft, 'Draft not found', 'DRAFT_NOT_FOUND');
  const input =
    draft && previous
      ? editReview(draft, review, previous.version)
      : captureReview(artifact, review, at);
  const id = draft?.id ?? operation;
  if (!draft) ensureNewReview(artifact, id);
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
        ? artifact.drafts.filter((item) => item !== draft)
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
      reviews: [acceptedReview(saved)],
    },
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
    equalJson(capture(draft.content), capture(input)),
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

function writeOperation(
  artifact: Artifact,
  write: OperationWrite,
): OutcomeOf<OperationWrite['type']> {
  const prior = priorOperation(artifact, write.operation, write.at);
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
      const next = take(artifact, write.resume);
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
    case 'expire':
      return updated(expire(artifact, write.at));
    case 'release':
      return updated(release(artifact, write));
    case 'clean':
      return {
        status: 'cleaned',
        ...clean(artifact, !!write.completedOnly),
      } satisfies OutcomeOf<'clean'>;
    case 'saveDraft':
      return saveDraft(artifact, write);
    case 'removeDraft': {
      const draft = artifact.drafts.find(({ id }) => id === write.id);
      checkDraft(draft, write);
      return updated({
        ...artifact,
        drafts: artifact.drafts.filter((review) => review !== draft),
      });
    }
    case 'setInstruction': {
      ensure(
        artifact.instructionVersion === write.instructionVersion,
        'Instruction changed while it was open',
        'STALE_DRAFT',
      );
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
  if (result.artifact === artifact && write.type !== 'expire') return result;
  const next = pruneOperations(result.artifact, at);
  if (next === artifact) return result;
  return { ...result, artifact: { ...next, version: artifact.version + 1 } };
}
