/** The public `humagent/protocol` entry: what an agent or an integrator needs to run the agent loop and read a delivery. */
export type {
  Change,
  Context,
  ItemProjection,
  ItemSelector,
  ItemState,
  QueryItem,
  QueryResult,
  Review,
  Summary,
  Target,
} from './schemas';
export type { AgentState } from './schemas';
export type { Json } from './schemas';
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
} from './wire';
export { PROTOCOL_VERSION } from './wire';
export type { AttemptConflict } from './schemas';
import type { Input, Output } from './operations';
import type { AgentName } from './roles';

export type { AgentName };
export type AgentInput<K extends AgentName> = Input<K>;
type Result<T> = T extends AsyncIterable<infer Event> ? Event : T;
export type AgentOutput<K extends AgentName> = Result<Output<K>>;
export {
  delivery as deliverySchema,
  errorBody as errorBodySchema,
  review as reviewSchema,
  waitResult as waitResultSchema,
} from './schemas';
