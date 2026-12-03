import {
  acceptance,
  acceptedReview,
  draftVersion,
  feedbackMode,
  outcome,
  savedReview,
  sourceBinding,
} from '@humagent/contracts/schemas';
import { cloneJson } from '@humagent/contracts/values';
import type { Artifact } from '@humagent/core/session';
import { ensure } from '@humagent/server/validation';
import * as z from 'zod/mini';

import { object } from '#local/validation';

export const FORMAT = 8;

const ids = z.array(z.string());
const count = z.int().check(z.gte(0));
const submission = z.strictObject({
  id: acceptance.shape.operation,
  revision: acceptance.shape.revision,
  intent: z.union([
    z.omit(acceptance, { operation: true, revision: true }),
    z.strictObject({
      kind: z.literal('live'),
      previous: z.optional(draftVersion),
    }),
  ]),
  source: sourceBinding,
  reviews: z.array(acceptedReview),
  instruction: z.optional(
    z.strictObject({
      text: z.string().check(z.minLength(1)),
      outcome: z.optional(outcome),
      cleared: z.optional(z.literal(true)),
    }),
  ),
});
const receipt = z.strictObject({
  id: z.string(),
  items: z.array(
    z.strictObject({
      submission: z.string(),
      reviews: ids,
      instruction: z.boolean(),
    }),
  ),
});

const storedArtifact = z.strictObject({
  id: z.string(),
  title: z.string(),
  source: sourceBinding,
  sessionKey: z.string().check(z.regex(/^[\w-]+$/)),
  createdAt: z.int(),
  ended: z.boolean(),
  mode: feedbackMode,
  version: count,
  lastWriteAt: z.int(),
  drafts: z.array(savedReview),
  instruction: z.string(),
  instructionVersion: count,
  submissions: z.array(submission),
  attempt: z.optional(
    z.strictObject({ id: z.string(), receipts: z.array(receipt) }),
  ),
  retiredAttempts: ids,
  changeOrder: count,
} satisfies Record<keyof Artifact, unknown>);

function unique(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function validateReferences({
  drafts,
  submissions,
  attempt,
  retiredAttempts,
}: Artifact) {
  const bySubmission = new Map(submissions.map((item) => [item.id, item]));
  const reviews = [...drafts, ...submissions.flatMap(({ reviews }) => reviews)];
  ensure(
    unique(reviews.map(({ id }) => id)) &&
      reviews.every(({ context }) => context.source) &&
      bySubmission.size === submissions.length &&
      (!attempt ||
        (!retiredAttempts.includes(attempt.id) &&
          unique(attempt.receipts.map(({ id }) => id)))),
    'Invalid stored artifact references',
  );
  for (const receipt of attempt?.receipts ?? []) {
    ensure(
      receipt.items.length &&
        unique(receipt.items.map(({ submission }) => submission)),
      'Invalid stored receipt membership',
    );
    for (const item of receipt.items) {
      const submission = bySubmission.get(item.submission);
      const ids = new Set(submission?.reviews.map(({ id }) => id));
      ensure(
        submission &&
          unique(item.reviews) &&
          item.reviews.every((id) => ids.has(id)) &&
          (item.reviews.length || item.instruction) &&
          (!item.instruction ||
            (submission.instruction && !submission.instruction.cleared)),
        'Invalid stored receipt membership',
      );
    }
  }
}

export function readArtifact(file: unknown, id: string): Artifact {
  object(file, 'Artifact file');
  ensure(file.format === FORMAT, 'Unsupported artifact format');
  const value = file.artifact;
  object(value, 'Stored artifact');
  if (Array.isArray(value.drafts))
    value.drafts.forEach((item: unknown) => cloneJson(item));
  if (Array.isArray(value.submissions))
    for (const submission of value.submissions) {
      object(submission, 'Stored submission');
      if (Array.isArray(submission.reviews))
        submission.reviews.forEach((item: unknown) => cloneJson(item));
    }
  const parsed = storedArtifact.safeParse(value);
  ensure(parsed.success && parsed.data.id === id, 'Invalid stored artifact');
  validateReferences(parsed.data);
  return parsed.data;
}
