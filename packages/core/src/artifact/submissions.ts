import type { Outcome } from '@humagent/contracts/schemas';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { equalJson } from './reviews';
import type {
  Artifact,
  Membership,
  Receipt,
  Submission,
  WriteOf,
} from './types';
import { text } from './validate';

export function accept(artifact: Artifact, write: WriteOf<'send'>) {
  const { type: _, at: _at, operation, revision, ...intent } = write;
  const { checked, instructionVersion } = intent;
  const previous = artifact.submissions.find(({ id }) => id === operation);
  if (previous) {
    ensure(
      previous.revision === revision && equalJson(previous.intent, intent),
      'Send ID already names different content',
      'OPERATION_CONFLICT',
    );
    return artifact;
  }
  text(operation, 'Send ID', LIMITS.key);
  text(revision, 'Revision', LIMITS.key);
  const versions = new Map(checked.map(({ id, version }) => [id, version]));
  ensure(
    checked.length === versions.size && checked.length <= LIMITS.pending,
    'Select each draft once',
    'INVALID_SELECTION',
  );
  const reviews = artifact.drafts.filter(
    ({ id, draftVersion }) => versions.get(id) === draftVersion,
  );
  ensure(
    reviews.length === checked.length &&
      instructionVersion === artifact.instructionVersion,
    'Drafts or instruction changed before Send',
    'STALE_DRAFT',
  );
  ensure(!artifact.ended, 'Artifact has ended', 'ENDED');
  const instruction = artifact.instruction.trim()
    ? { text: artifact.instruction }
    : undefined;
  ensure(
    reviews.length || instruction,
    'Select a draft or add an instruction',
    'EMPTY_SEND',
  );
  const submission: Submission = {
    id: operation,
    revision,
    intent,
    source: artifact.source,
    reviews,
    ...(instruction ? { instruction } : {}),
  };
  return appendSubmission(
    {
      ...artifact,
      drafts: artifact.drafts.filter(({ id }) => !versions.has(id)),
      instruction: '',
      instructionVersion: artifact.instructionVersion + 1,
    },
    submission,
  );
}

export function appendSubmission(artifact: Artifact, submission: Submission) {
  ensure(
    artifact.submissions.length < LIMITS.feedback,
    'Submission limit reached',
    'LIMIT_REACHED',
  );
  return {
    ...artifact,
    submissions: [...artifact.submissions, submission],
  };
}

export function pendingItems(submission: Submission): Membership {
  return {
    submission: submission.id,
    reviews: submission.reviews
      .filter(({ outcome }) => !outcome)
      .map(({ id }) => id),
    instruction:
      !!submission.instruction &&
      !submission.instruction.outcome &&
      !submission.instruction.cleared,
  };
}

export const hasItems = (item: Membership) =>
  item.reviews.length > 0 || item.instruction;

function attemptOf(artifact: Artifact, id: string) {
  ensure(
    artifact.attempt?.id === id,
    'Processing attempt is no longer active',
    'STALE_ATTEMPT',
  );
  return artifact.attempt;
}

function nextGeneration(artifact: Artifact) {
  const generation = artifact.attemptGeneration + 1;
  ensure(Number.isSafeInteger(generation), 'Processing attempt limit reached');
  return generation;
}

export function nextAttemptId(artifact: Artifact, nonce: string) {
  return `${nextGeneration(artifact)}-${nonce}`;
}

function assignAttempt(artifact: Artifact, id: string): Artifact {
  const generation = nextGeneration(artifact);
  const prefix = `${generation}-`;
  ensure(
    id.startsWith(prefix) && id.length > prefix.length,
    `New attempt ID ${JSON.stringify(id)} must start with ${prefix} and include a suffix`,
    'STALE_ATTEMPT',
  );
  return {
    ...artifact,
    attemptGeneration: generation,
    attempt: { id, receipts: [] },
  };
}

export function claim(artifact: Artifact, id: string) {
  if (!artifact.attempt) return assignAttempt(artifact, id);
  attemptOf(artifact, id);
  return artifact;
}

export function release(
  artifact: Artifact,
  { attempt, to }: WriteOf<'release'>,
) {
  attemptOf(artifact, attempt);
  return to ? assignAttempt(artifact, to) : { ...artifact, attempt: undefined };
}

function receiptOf(artifact: Artifact, id: string, attempt?: string) {
  if (attempt !== undefined) attemptOf(artifact, attempt);
  const receipt = artifact.attempt?.receipts.find((entry) => entry.id === id);
  ensure(
    receipt,
    'Receipt is unknown or superseded for this artifact',
    'STALE_RECEIPT',
  );
  return receipt;
}

function intersectItems(item: Membership, available: Membership): Membership {
  const ids = new Set(available.reviews);
  return {
    submission: item.submission,
    reviews: item.reviews.filter((id) => ids.has(id)),
    instruction: item.instruction && available.instruction,
  };
}

export function pendingReceipt(
  receipt: Receipt,
  pending: ReadonlyMap<string, Membership>,
): Receipt {
  return {
    ...receipt,
    items: receipt.items.flatMap((item) => {
      const available = pending.get(item.submission);
      return available
        ? [intersectItems(item, available)].filter(hasItems)
        : [];
    }),
  };
}

export function take(artifact: Artifact, id: string, resume: boolean) {
  const attempt = artifact.attempt;
  ensure(attempt, 'No active processing attempt', 'STALE_ATTEMPT');
  const pending = new Map(
    artifact.submissions.map((submission) => [
      submission.id,
      pendingItems(submission),
    ]),
  );
  const held = attempt.receipts.map((receipt) =>
    pendingReceipt(receipt, pending),
  );
  for (const receipt of held)
    for (const item of receipt.items) {
      const remaining = pending.get(item.submission)!;
      const used = new Set(item.reviews);
      pending.set(item.submission, {
        ...remaining,
        reviews: remaining.reviews.filter((review) => !used.has(review)),
        instruction: remaining.instruction && !item.instruction,
      });
    }
  const items = Array.from(pending.values())
    .filter(hasItems)
    .slice(0, LIMITS.feedbackPerReceipt);
  if (!items.length)
    return {
      artifact,
      receipt: resume
        ? held.find((receipt) => receipt.items.length)
        : undefined,
    };
  const receipt: Receipt = { id, items };
  return {
    artifact: {
      ...artifact,
      attempt: { ...attempt, receipts: [...attempt.receipts, receipt] },
    },
    receipt,
  };
}

function record(
  artifact: Artifact,
  items: readonly Membership[],
  outcome: Outcome,
) {
  const bySubmission = new Map(items.map((item) => [item.submission, item]));
  return {
    ...artifact,
    submissions: artifact.submissions.map((submission) => {
      const item = bySubmission.get(submission.id);
      if (!item) return submission;
      const ids = new Set(item.reviews);
      return {
        ...submission,
        reviews: submission.reviews.map((review) =>
          ids.has(review.id) ? { ...review, outcome } : review,
        ),
        ...(item.instruction && submission.instruction
          ? { instruction: { ...submission.instruction, outcome } }
          : {}),
      };
    }),
  };
}

export function complete(artifact: Artifact, write: WriteOf<'complete'>) {
  const receipt = receiptOf(artifact, write.receipt, write.attempt);
  const remaining = pendingReceipt(
    receipt,
    new Map(artifact.submissions.map((item) => [item.id, pendingItems(item)])),
  );
  return remaining.items.length
    ? record(artifact, remaining.items, { state: 'completed' })
    : artifact;
}

export function report(artifact: Artifact, write: WriteOf<'report'>) {
  const { review, instruction, outcome } = write;
  const receipt = receiptOf(artifact, write.receipt, write.attempt);
  ensure(!!review !== !!instruction, 'Specify one review or instruction');
  if (outcome.note !== undefined)
    text(outcome.note, 'Outcome note', LIMITS.comment, true);
  const item = receipt.items.find((item) =>
    review
      ? item.reviews.includes(review)
      : item.submission === instruction && item.instruction,
  );
  ensure(item, 'Item is outside this receipt', 'STALE_RECEIPT');
  return record(
    artifact,
    [
      {
        submission: item.submission,
        reviews: review ? [review] : [],
        instruction: !!instruction,
      },
    ],
    outcome,
  );
}

function removable(outcome: Outcome | undefined, completedOnly: boolean) {
  return !!outcome && (!completedOnly || outcome.state === 'completed');
}

function cleanSubmission(
  submission: Submission,
  completedOnly: boolean,
): Submission[] {
  const { instruction } = submission;
  const reviews = submission.reviews.filter(
    ({ outcome }) => !removable(outcome, completedOnly),
  );
  const clearInstruction = removable(instruction?.outcome, completedOnly);
  if (
    !reviews.length &&
    (!instruction || instruction.cleared || clearInstruction)
  )
    return [];
  if (reviews.length === submission.reviews.length && !clearInstruction)
    return [submission];
  return [
    {
      ...submission,
      reviews,
      // Retained reviews still need the applicable instruction.
      ...(instruction && clearInstruction
        ? { instruction: { text: instruction.text, cleared: true } }
        : {}),
    },
  ];
}

export function clean(artifact: Artifact, completedOnly: boolean): Artifact {
  const submissions = artifact.submissions.flatMap((submission) =>
    cleanSubmission(submission, completedOnly),
  );
  if (
    submissions.length === artifact.submissions.length &&
    submissions.every(
      (submission, index) => submission === artifact.submissions[index],
    )
  )
    return artifact;
  const available = new Map(
    submissions.map((submission) => [
      submission.id,
      {
        submission: submission.id,
        reviews: submission.reviews.map(({ id }) => id),
        instruction:
          !!submission.instruction && !submission.instruction.cleared,
      },
    ]),
  );
  const attempt = artifact.attempt && {
    ...artifact.attempt,
    receipts: artifact.attempt.receipts
      .map((receipt) => pendingReceipt(receipt, available))
      .filter((receipt) => receipt.items.length),
  };
  return { ...artifact, submissions, attempt };
}
