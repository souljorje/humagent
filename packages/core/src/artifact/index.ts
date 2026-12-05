export { apply, createArtifact } from './transitions';
export { ensureOperationTime, findConfirmation } from './operation-records';
export type { Artifact, WriteRequest } from './types';
export { agentView, ownerView, queryView } from './projections';
export {
  hasPendingReviews,
  isAgentClaimId,
  hasUnfinishedReceipts,
  nextAgentClaimId,
  hasValidReceiptReferences,
} from './receipts';

export { isSameSource, sourceIdentity } from './sources';
export type { SourceIdentity } from './sources';
