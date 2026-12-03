/** The public `humagent/protocol` entry: what an agent or an integrator needs to run the agent loop and read a delivery. */
export type {
  Change,
  Context,
  Review,
  Summary,
  Target,
} from '@/shared/reviews';
export type { AgentState } from '@/shared/snapshots';
export type { Json } from '@/shared/json';
export type {
  AgentView,
  DeliveredFeedback as Feedback,
  Delivery,
  ErrorBody,
  OpenedSession,
  OpenOnlyResult,
  StatusResult,
  WaitEvent,
  WaitResult,
} from './contracts';
export type { AgentInput, AgentName, AgentOutput } from './operations';
export {
  delivery as deliverySchema,
  errorBody as errorBodySchema,
  review as reviewSchema,
  waitResult as waitResultSchema,
} from './schemas';
