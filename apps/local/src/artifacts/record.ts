import {
  type Artifact,
  ARTIFACT_FORMAT,
  artifactFile,
} from '@humagent/contracts/schemas';
import { ensure } from '@humagent/core/errors';
import { validateJson } from '@humagent/shared';

import { object } from '#local/validation';

const INVALID_RECEIPT_MEMBERSHIP = 'Invalid stored receipt membership';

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
      INVALID_RECEIPT_MEMBERSHIP,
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
        INVALID_RECEIPT_MEMBERSHIP,
      );
    }
  }
}

// Stored reviews have the same depth budget at either position.
function reviewRoot(path: readonly (string | number)[]) {
  return (
    path[0] === 'artifact' &&
    ((path.length === 3 &&
      path[1] === 'drafts' &&
      typeof path[2] === 'number') ||
      (path.length === 5 &&
        path[1] === 'submissions' &&
        typeof path[2] === 'number' &&
        path[3] === 'reviews' &&
        typeof path[4] === 'number'))
  );
}

export function readArtifact(file: unknown, id: string): Artifact {
  object(file, 'Artifact file');
  ensure(
    Object.getOwnPropertyDescriptor(file, 'format')?.value === ARTIFACT_FORMAT,
    'Unsupported artifact format. Expected format ' + ARTIFACT_FORMAT,
  );
  validateJson(file, reviewRoot);
  object(file.artifact, 'Stored artifact');
  const parsed = artifactFile.safeParse(file);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid stored artifact at ${issue?.path.slice(1).join('.') || 'root'}. ${issue?.message ?? ''}`,
    );
  }
  const { artifact } = parsed.data;
  ensure(artifact.id === id, 'Artifact ID does not match the filename');
  validateReferences(artifact);
  return artifact;
}
