import { type Artifact, storedArtifact } from '@humagent/contracts/schemas';
import { cloneJson } from '@humagent/contracts/values';
import { ensure } from '@humagent/server/validation';

import { object } from '#local/validation';

export const FORMAT = 9;

function unique(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function validateReferences({
  drafts,
  submissions,
  attempt,
  attemptGeneration,
}: Artifact) {
  const bySubmission = new Map(submissions.map((item) => [item.id, item]));
  const reviews = [...drafts, ...submissions.flatMap(({ reviews }) => reviews)];
  ensure(
    unique(reviews.map(({ id }) => id)) &&
      bySubmission.size === submissions.length &&
      (!attempt ||
        (attemptGeneration > 0 &&
          attempt.id.startsWith(`${attemptGeneration}-`) &&
          attempt.id.length > String(attemptGeneration).length + 1 &&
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
  ensure(
    file.format === FORMAT,
    'Unsupported artifact format. Expected format ' + FORMAT,
  );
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
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid stored artifact at ${issue?.path.join('.') || 'root'}. ${issue?.message ?? ''}`,
    );
  }
  ensure(parsed.data.id === id, 'Artifact ID does not match the filename');
  validateReferences(parsed.data);
  return parsed.data;
}
