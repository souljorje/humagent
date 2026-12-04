import type {
  AcceptedReview,
  FeedbackMode,
  InstructionResult,
  Outcome,
  OutcomeState,
  Progress,
  Review,
  SavedReview,
} from './reviews';

export type Role = 'owner' | 'agent';

export type Source =
  | { readonly kind: 'file'; readonly value: string; readonly network: boolean }
  | {
      readonly kind: 'url';
      readonly value: string;
      readonly network: true;
      readonly host: string;
    };

interface SourceAddress {
  kind: Source['kind'];
  value: string;
}

interface ArtifactView {
  id: string;
  title: string;
  createdAt: number;
  ended: boolean;
  instruction: string;
  source: SourceAddress;
}

export interface OwnerView extends ArtifactView {
  mode: FeedbackMode;
  instructionVersion: number;
  progress: Progress;
  instructions: InstructionResult[];
  pending: SavedReview[];
  sent: (AcceptedReview & { readonly submission: string })[];
}

export interface OwnerSnapshot {
  readonly version: number;
  readonly artifact: OwnerView;
}

/** What the owner sees of the agent. */
export const AGENT_STATES = ['idle', 'connected', 'sent', 'working'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

interface SentFeedback {
  id: string;
  reviewIds: readonly string[];
  revision: string;
  status: 'queued' | 'delivered' | 'reported';
  progress: Progress;
}

export interface AgentView extends ArtifactView {
  pending: Pick<Review, 'id' | 'tool' | 'summary' | 'context'>[];
  sent: SentFeedback[];
  agent: AgentState;
  attempt?: string;
}

/** Live state that can change without a persisted artifact write. */
export interface OwnerActivity {
  readonly agent: AgentState;
}

export type LiveSnapshot = OwnerSnapshot & OwnerActivity;

export interface ArtifactReadError {
  readonly id: string;
  readonly path: string;
  readonly reason: string;
}

export type StatusResult =
  | AgentView
  | {
      readonly artifacts: readonly AgentView[];
      readonly errors: readonly ArtifactReadError[];
    };

export interface QueryItem {
  readonly submission: string;
  readonly revision: string;
  readonly source: Source;
  readonly instruction?: string;
  readonly instructionOutcome?: Outcome;
  readonly review?: Review;
  readonly outcome?: Outcome;
}

export interface QueryResult {
  readonly items: readonly QueryItem[];
  readonly next?: string;
}

export interface QueryFilter {
  readonly submission?: string;
  readonly tool?: string;
  readonly state?: OutcomeState | 'pending';
  readonly limit?: string;
  readonly cursor?: string;
}
