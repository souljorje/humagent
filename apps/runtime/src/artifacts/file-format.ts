import {
  type Artifact,
  ARTIFACT_FORMAT,
  artifactFile,
  type ReviewLifecycle,
} from '@humagent/contracts/stored';
import { hasValidReceiptReferences } from '@humagent/core/artifact';
import { ensure } from '@humagent/core/errors';
import { ensureValidJson, instructionTool } from '@humagent/shared';

import { ensurePlainObject } from '#runtime/http/validation';

function hasUniqueIds(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function ensureValidConversation({ conversation, state }: ReviewLifecycle) {
  const responses = new Set<string>();
  for (const entry of conversation) {
    if (entry.kind === 'response') {
      ensure(!responses.has(entry.id), 'Duplicate stored response ID');
      responses.add(entry.id);
    } else ensure(responses.has(entry.block), 'Invalid stored clarification');
  }
  ensure(
    state.kind !== 'blocked' || responses.has(state.block),
    'Invalid stored requested action',
  );
}

function hasValidReviewReferences({ reviews, submissions }: Artifact) {
  const groups = Map.groupBy(reviews, ({ submission }) => submission);
  return (
    submissions.length === groups.size &&
    submissions.every(({ id, reviewIds, instruction }) => {
      const group = groups.get(id);
      if (!group || reviewIds.length !== group.length) return false;
      const instructionReviews = group.filter(
        ({ content }) => content.tool === instructionTool.id,
      );
      const accepted = instructionReviews[0];
      return (
        group.every((review, index) => review.id === reviewIds[index]) &&
        instructionReviews.length <= 1 &&
        (!accepted ||
          (instruction === undefined &&
            accepted.id !== id &&
            !!accepted.content.summary.comment))
      );
    })
  );
}

function ensureValidArtifactReferences(artifact: Artifact) {
  const { drafts, reviews, submissions, operations, claim, claimGeneration } =
    artifact;
  for (const review of reviews) ensureValidConversation(review);
  ensure(
    hasUniqueIds([
      ...drafts.map(({ id }) => id),
      ...reviews.map(({ id }) => id),
    ]) &&
      hasUniqueIds(submissions.map(({ id }) => id)) &&
      hasValidReviewReferences(artifact) &&
      hasUniqueIds(operations.map(({ id }) => id)) &&
      (!claim ||
        (claimGeneration > 0 &&
          claim.id.startsWith(`${claimGeneration}-`) &&
          claim.id.length > String(claimGeneration).length + 1)),
    'Invalid stored artifact references',
  );
  ensure(
    hasValidReceiptReferences(artifact),
    'Invalid stored receipt reference',
  );
}

// Review content and local input keep the same depth budget in either collection.
function reviewRoot(path: readonly (string | number)[]) {
  const [artifact, collection, index, content] = path;
  return (
    artifact === 'artifact' &&
    typeof index === 'number' &&
    ((collection === 'drafts' && path.length === 3) ||
      ((collection === 'drafts' || collection === 'reviews') &&
        path.length === 4 &&
        content === 'content'))
  );
}

export function readArtifact(file: unknown, id: string): Artifact {
  ensurePlainObject(file, 'Artifact file');
  ensure(
    Object.getOwnPropertyDescriptor(file, 'format')?.value === ARTIFACT_FORMAT,
    'Unsupported artifact format. Expected format ' + ARTIFACT_FORMAT,
  );
  ensureValidJson(file, reviewRoot);
  ensurePlainObject(file.artifact, 'Stored artifact');
  const parsed = artifactFile.safeParse(file);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid stored artifact at ${issue?.path.slice(1).join('.') || 'root'}. ${issue?.message ?? ''}`,
    );
  }
  const { artifact } = parsed.data;
  ensure(artifact.id === id, 'Artifact ID does not match the filename');
  ensureValidArtifactReferences(artifact);
  return artifact;
}
