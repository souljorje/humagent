import type { Review, SavedReview } from './reviews';

export type Role = 'owner' | 'agent';

export interface Source {
  readonly kind: 'file' | 'url';
  readonly value: string;
  readonly network: boolean;
}

interface SourceAddress {
  kind: Source['kind'];
  value: string;
}

interface SessionView {
  id: string;
  title: string;
  createdAt: number;
  ended: boolean;
  instruction: string;
  source: SourceAddress;
}

export interface OwnerView extends SessionView {
  hasUnfinishedFeedback: boolean;
  pending: SavedReview[];
  sent: SavedReview[];
}

export interface OwnerSnapshot {
  readonly version: number;
  readonly session: OwnerView;
}

/** What the owner sees of the agent. */
export const AGENT_STATES = ['idle', 'connected', 'sent', 'working'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

interface SentFeedback {
  id: string;
  reviewIds: readonly string[];
  revision: string;
  status: 'queued' | 'delivered';
}

export interface AgentView extends SessionView {
  pending: Review[];
  sent: SentFeedback[];
  agent: AgentState;
}

/** Live state that can change without a persisted session write. */
export interface OwnerActivity {
  readonly agent: AgentState;
  readonly canSend: boolean;
}

export type LiveSnapshot = OwnerSnapshot & OwnerActivity;

export interface SessionReadError {
  readonly id: string;
  readonly message: string;
}

export type StatusResult =
  | AgentView
  | {
      readonly sessions: readonly AgentView[];
      readonly errors: readonly SessionReadError[];
    };
