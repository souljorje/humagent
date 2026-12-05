/** The public `humagent/protocol` entry: what an agent or an integrator needs to run the agent loop and read a delivery. */
import * as z from 'zod/mini';

import type { Infer } from './infer';

export type { AgentState, ReviewState } from './primitives';
export type { Change, Context, Json, Summary, Target } from './review';
export type {
  AgentReview,
  AgentView,
  AgentClaimConflict,
  Delivery,
  OpenedArtifact,
  OpenOnlyResult,
  QueryResult,
  StatusResult,
  SubmissionContext,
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
  waitResult as waitResultSchema,
} from './agent';
export { projectedReview as reviewSchema } from './accepted-review';

export const cliErrorSchema = z.object({
  error: z.looseObject({ code: z.string(), message: z.string() }),
});
export type CliError = Infer<typeof cliErrorSchema>;
