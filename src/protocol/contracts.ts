/** Addresses and messages shared by the server, CLI, and in-page client. */
import type { agentView, Delivery, ownerView } from '@/session';

export const RESERVED_PATH = '/__humagent';
export const RPC_PATH = `${RESERVED_PATH}/rpc`;
export const RPC_ROUTE = `${RPC_PATH}/:operation`;
export const OPEN_PATH = `${RESERVED_PATH}/open`;
export const LIVE_PATH = `${RESERVED_PATH}/live`;
export const LIVE_HEARTBEAT_MS = 5000;

export const OWNER_KEY_STORAGE = 'humagent.sessionKey';
export const OWNER_KEY_HEADER = 'x-humagent-session';
/** Offer this subprotocol first, followed by the prefixed session key. */
export const LIVE_PROTOCOL = 'humagent.v1';
export const LIVE_KEY_PREFIX = 'humagent.key.';

export interface OwnerBootstrap {
  readonly origin: string;
  /** Stable identity of this source page across session origins. */
  readonly page: string;
  readonly revision: string;
}

export interface JoinBootstrap {
  readonly sourcePath: string;
}

export interface OwnerSnapshot {
  readonly version: number;
  readonly session: ReturnType<typeof ownerView>;
}

export type LiveMessage =
  | ({ readonly event: 'snapshot' } & OwnerSnapshot)
  | { readonly event: 'heartbeat' };

export interface ErrorBody {
  readonly error: string;
  readonly message: string;
}

export type AgentView = ReturnType<typeof agentView>;

export type StatusResult =
  | AgentView
  | {
      readonly sessions: readonly AgentView[];
      readonly errors: readonly {
        readonly id: string;
        readonly message: string;
      }[];
    };

export interface OpenedSession {
  readonly session: string;
  /** Private join URL with the session key in its fragment. */
  readonly url: string;
  /** An owner is already connected. */
  readonly viewing: boolean;
  readonly source: Delivery['source'];
  readonly note: string;
}

/** An open-only wait can also carry the view after receipt completion. */
export type OpenOnlyResult = OpenedSession & Partial<AgentView>;

export type WaitResult =
  | OpenOnlyResult
  | (Delivery & { readonly session: string })
  | { readonly status: 'ended' | 'interrupted'; readonly session: string };

export type WaitEvent =
  | ({ readonly event: 'opened' } & OpenedSession)
  | { readonly event: 'result'; readonly result: WaitResult };

export type WaitFrame = WaitEvent | ({ readonly event: 'error' } & ErrorBody);
