/** The public `humagent/protocol` entry: what an agent or an integrator needs to run the agent loop and read a delivery. */
export type {
  AgentState,
  ItemProjection,
  ItemSelector,
  ItemState,
} from './primitives';
export type { Change, Context, Json, Review, Summary, Target } from './review';
export type {
  AgentView,
  AttemptConflict,
  DeliveredFeedback as Feedback,
  Delivery,
  ErrorBody,
  OpenedArtifact,
  OpenOnlyResult,
  QueryItem,
  QueryResult,
  StatusResult,
  WaitEvent,
  WaitResult,
} from './agent';
export { PROTOCOL_VERSION } from './wire';
import type { AgentName, AgentResult } from './capabilities';

export type { AgentInput, AgentName } from './capabilities';
type Result<T> = T extends AsyncIterable<infer Event> ? Event : T;
export type AgentOutput<K extends AgentName> = Result<AgentResult<K>>;
export {
  delivery as deliverySchema,
  errorBody as errorBodySchema,
  waitResult as waitResultSchema,
} from './agent';
export { review as reviewSchema } from './review';
