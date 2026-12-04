/** The public `humagent/protocol` entry: what an agent or an integrator needs to run the agent loop and read a delivery. */
export type {
  Change,
  Context,
  Outcome,
  OutcomeState,
  QueryResult,
  Review,
  Summary,
  Target,
} from '@humagent/contracts/schemas';
export type { AgentState } from '@humagent/contracts/schemas';
export type { Json } from '@humagent/contracts/schemas';
export type {
  AgentView,
  DeliveredFeedback as Feedback,
  Delivery,
  ErrorBody,
  OpenedArtifact,
  OpenOnlyResult,
  StatusResult,
  WaitEvent,
  WaitResult,
} from '@humagent/contracts/wire';
export { PROTOCOL_VERSION } from '@humagent/contracts/wire';
export type { AttemptConflict } from '@humagent/contracts/schemas';
import type { Input, Output } from '@humagent/contracts/operations';
import type { AgentName } from '@humagent/contracts/roles';

export type { AgentName };
export type AgentInput<K extends AgentName> = Input<K>;
type Result<T> = T extends AsyncIterable<infer Event> ? Event : T;
export type AgentOutput<K extends AgentName> = Result<Output<K>>;
export {
  delivery as deliverySchema,
  errorBody as errorBodySchema,
  review as reviewSchema,
  waitResult as waitResultSchema,
} from '@humagent/contracts/schemas';
